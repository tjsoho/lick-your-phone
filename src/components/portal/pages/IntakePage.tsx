"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Check,
  ClipboardList,
  Download,
  ExternalLink,
  FileSignature,
  Loader2,
  Lock,
  ScrollText,
} from "lucide-react";
import { useCopy, useProposal } from "../ProposalContext";
import FlowProgress from "../FlowProgress";
import { FIELD_COMPONENTS, IntakeSectionHeading } from "@/components/intake";
import { saveIntakeResponses, completeIntake } from "@/server-actions/intake";
import Reveal, { revealDelay } from "../Reveal";

/**
 * A "same as above" shortcut, declared on the first question of a section.
 *
 * `pairs` are [target label, source label] within the same page, so the same
 * mechanism works for any section without naming question ids in code:
 *   { "same_as": { "label": "Same as director",
 *                  "pairs": [["First Name", "Director First Name"]] } }
 *
 * An empty `label` falls back to the editable "Same as above" wording.
 */
type SameAsConfig = {
  label: string;
  pairs: [string, string][];
};

function readSameAs(config: unknown): SameAsConfig | null {
  const raw = (config as { same_as?: unknown } | null)?.same_as;
  if (!raw || typeof raw !== "object") return null;
  const { label, pairs } = raw as { label?: unknown; pairs?: unknown };
  if (!Array.isArray(pairs) || pairs.length === 0) return null;
  return {
    label: typeof label === "string" ? label : "",
    pairs: pairs.filter(
      (p): p is [string, string] =>
        Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "string"),
    ),
  };
}

/**
 * THE BAR ALONG THE BOTTOM.
 *
 * Every other screen in the portal carries the stage tracker in the fixed bar
 * at the foot of the deck, beside Back and Next. This form used to carry its
 * own across the top instead, and the agency asked for one answer: "all the
 * others are at the bottom of the page, maybe it would be good to keep them
 * consistent. either all on the top margin or bottom, but consistent."
 *
 * So the form builds the deck's bar itself — it is a route rather than a
 * slide, and its own Back and Continue have to share that bar — down to the
 * chrome: the hairline rule, the black at 80% with the blur behind it, and a
 * 1400px row at `px-6 py-3` holding three slots. `Back | tracker | Next`
 * there, `Back | tracker | Continue` here.
 *
 * It is the last child of a `h-full` flex column rather than `position:
 * fixed`: the scroller above it is then sized by what is left over, so the
 * one screen in the portal that may scroll still scrolls, and no answer ends
 * up underneath the bar.
 */
function FlowBar({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex-shrink-0 border-t border-lyp-white/10 bg-lyp-black/80 backdrop-blur-md">
      {/* `justify-between` with an empty slot at either end is how the deck's
          bar holds its tracker in the middle when a button is hidden, so the
          All Done screen does the same rather than inventing a second
          layout. */}
      <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-3 px-6 py-3">
        {children}
      </div>
    </div>
  );
}

interface IntakePageProps {
  questions: IntakeQuestionWithConditions[];
  providers: Provider[];
  existingResponses: Record<string, unknown>;
  /**
   * Whether a signed agreement exists to download. Resolved server-side from
   * the documents table: a proposal that reached this form has been signed,
   * but the document behind it can still be missing, and a button that 404s
   * is worse than no button.
   */
  hasContract: boolean;
  /** Page number to the name the agency gave it, where they gave one. */
  pageTitles?: Record<number, string>;
  /**
   * The dashboard is looking at the form, not a client filling it in.
   *
   * The agency asked to see the whole form without having to make a test
   * proposal and walk it through signing: "in order to see my new question I
   * had to test it." So the same component serves that view, reading the real
   * questions, and this flag is the one difference: nothing is written. No
   * answer is autosaved, no step is saved on the way past, and the last step
   * does not submit. It is the component's own guard rather than a stand-in
   * proposal, because a stand-in would still be an id these writes could aim
   * at.
   */
  preview?: boolean;
}

/**
 * Whether a question opens with the proposal's own email already in it.
 *
 * Keyed off `field_type` alone — the one thing about a question that stays
 * true when the lead rewords its label or renumbers the page. Every email
 * question is asking for a way to reach this client, so every one of them
 * starts from the address we already hold. A question that shouldn't (an
 * accountant's, say) opts out in its own data with `{"prefill": false}`.
 */
function prefillsClientEmail(q: IntakeQuestionWithConditions): boolean {
  if (q.field_type !== "email") return false;
  return (q.config as { prefill?: unknown } | null)?.prefill !== false;
}

/**
 * The saved answers, with the client's email filled into the email questions
 * they have never answered.
 *
 * It fills blanks only: a question with a row of its own — including one the
 * client deliberately emptied — is left exactly as they left it. The value is
 * a real, editable answer from the first render, so whatever they type over
 * it is what gets saved.
 */
function withClientEmail(
  saved: Record<string, unknown>,
  questions: IntakeQuestionWithConditions[],
  email: string | null | undefined,
): Record<string, unknown> {
  if (!email) return saved;

  const next = { ...saved };
  for (const q of questions) {
    if (!prefillsClientEmail(q)) continue;
    if (Object.prototype.hasOwnProperty.call(saved, q.id)) continue;
    next[q.id] = email;
  }
  return next;
}

/**
 * Field types whose answer is CHOSEN from a set rather than typed. If such a
 * question has an empty set, there is literally nothing the client can do with
 * it — so a required one must not be allowed to block the form.
 */
const OPTION_FIELD_TYPES = new Set([
  "radio",
  "checkbox",
  "multiselect",
  "provider_picker",
]);

/**
 * How many options a question can actually offer right now.
 *
 * `null` means the question is not option-based (free text, a file, an
 * address) and the count does not apply. `0` means it IS option-based and has
 * nothing to offer — a photographer picker in a region with no photographers
 * on the books, for instance.
 *
 * Deliberately generic: it keys off the question's own option set, not off a
 * hardcoded id, slug or field type, so any future question that ends up with
 * an empty set behaves the same way without another patch here.
 */
function availableOptionCount(
  q: IntakeQuestionWithConditions,
  providers: Provider[],
): number | null {
  if (!OPTION_FIELD_TYPES.has(q.field_type)) return null;

  if (q.field_type === "provider_picker") {
    // Mirrors ProviderPickerField's own filter, so what validation counts is
    // exactly what the client is shown.
    const providerType = (q.config as Record<string, string> | null)
      ?.providerType;
    return (providers ?? []).filter(
      (p) => !providerType || p.type === providerType,
    ).length;
  }

  return Array.isArray(q.options) ? q.options.length : 0;
}

/**
 * Whether a question shows, given what the client bought and what they have
 * answered so far. Module scope on purpose: the form uses it to decide what to
 * draw, and `resumeAtPage` below uses it to decide where to put the client
 * back. One rule, used twice, so the two can never disagree.
 */
function questionIsVisible(
  q: IntakeQuestionWithConditions,
  responses: Record<string, unknown>,
  signedServiceIds: Set<string>,
): boolean {
  if (q.intake_conditions.length === 0) return true;

  // Conditions of the SAME kind are alternatives; different kinds all have
  // to hold. Two "service signed" rows on one question mean "either of
  // these services", which is how the agency writes them — the
  // videographer picker is tied to both videography services and is meant
  // to appear for a client who bought one of them. ANDing those hid it
  // from everyone who had not bought both.
  const met = (c: IntakeQuestionWithConditions["intake_conditions"][number]) => {
    switch (c.condition_type) {
      case "service_signed":
        if (!c.condition_service_id) return true;
        return signedServiceIds.has(c.condition_service_id);

      case "venue_state":
        // If no state filtering is possible at client level, show the question
        // The provider picker will filter by state server-side
        return true;

      case "answer_equals":
        if (!c.condition_question_id || c.condition_value == null) return true;
        return responses[c.condition_question_id] === c.condition_value;

      default:
        return true;
    }
  };

  const byKind = new Map<string, IntakeQuestionWithConditions["intake_conditions"]>();
  for (const c of q.intake_conditions) {
    const list = byKind.get(c.condition_type) ?? [];
    list.push(c);
    byKind.set(c.condition_type, list);
  }

  return [...byKind.values()].every((group) => group.some(met));
}

/**
 * WHERE A RETURNING CLIENT PICKS UP.
 *
 * The form used to open on step one every time, however much had already been
 * answered. A client who signed, filled in four steps and closed the tab came
 * back to a form that looked untouched — their answers were all still there,
 * but they had to page through them to find where they had stopped.
 *
 * This returns the first step that still has an unanswered required question,
 * using exactly the rules the Next button validates against: invisible
 * questions do not count, nor does a required question with no options to
 * choose from, because that one can never be satisfied and would strand them.
 *
 * If every step is already satisfied they land on the last one, which is where
 * the submit button is, rather than being made to walk the whole form again.
 */
function resumeAtPage(
  questions: IntakeQuestionWithConditions[],
  responses: Record<string, unknown>,
  providers: Provider[],
  signedServiceIds: Set<string>,
): number {
  const pageNumbers = [...new Set(questions.map((q) => q.page_number))].sort(
    (a, b) => a - b,
  );
  if (pageNumbers.length === 0) return 1;

  for (const pageNumber of pageNumbers) {
    const unfinished = questions.some((q) => {
      if (q.page_number !== pageNumber) return false;
      if (!q.required) return false;
      if (q.field_type === "static_content") return false;
      if (!questionIsVisible(q, responses, signedServiceIds)) return false;
      if (availableOptionCount(q, providers) === 0) return false;
      const val = responses[q.id];
      return (
        val == null || val === "" || (Array.isArray(val) && val.length === 0)
      );
    });
    if (unfinished) return pageNumber;
  }

  // Every step is satisfied, so they land on the last one. The last one they
  // can actually see: a final page whose questions are all conditioned away
  // for this client has nothing on it, and opening there showed a blank
  // screen with no way forward or back.
  const withContent = pageNumbers.filter((pageNumber) =>
    questions.some(
      (q) =>
        q.page_number === pageNumber &&
        questionIsVisible(q, responses, signedServiceIds),
    ),
  );
  return (
    withContent[withContent.length - 1] ?? pageNumbers[pageNumbers.length - 1]
  );
}

export default function IntakePage({
  questions,
  providers,
  existingResponses,
  hasContract,
  pageTitles = {},
  preview = false,
}: IntakePageProps) {
  const { proposal, selections, agreement, updateProposal } = useProposal();
  const t = useCopy("intake");
  const [sameAsOn, setSameAsOn] = useState<Record<string, boolean>>({});
  // Prefilled once, at mount: from here on the answers are the client's own.
  const [responses, setResponses] = useState<Record<string, unknown>>(() =>
    withClientEmail(existingResponses ?? {}, questions, proposal.clientEmail),
  );
  /**
   * Opens on the step the client stopped at, not on step one. Computed once,
   * at mount, from the answers that came back with the page — see
   * `resumeAtPage`. `selections` is read directly rather than through the
   * `signedServiceIds` memo below, because this runs before it exists and only
   * ever runs once.
   */
  const [currentIntakePage, setCurrentIntakePage] = useState(() =>
    resumeAtPage(
      questions,
      withClientEmail(existingResponses ?? {}, questions, proposal.clientEmail),
      providers,
      new Set(selections.map((sel) => sel.serviceId)),
    ),
  );
  /** The form's own scroller — the one thing in the portal that may scroll. */
  const formScrollRef = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [completed, setCompleted] = useState(false);
  /** Reading the submitted answers back, rather than filling the form in. */
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState("");

  /**
   * Submitted answers are final. The client can read them; changing them goes
   * through the team. `intake_complete` is the only thing that locks the form,
   * and only a finished submission ever writes it — a part-filled form is
   * still `signed`, so nobody is locked out of work they haven't handed in.
   */
  const locked = completed || proposal.status === "intake_complete";

  /**
   * Every step starts at the top of itself.
   *
   * The scroller is shared by all the steps, so a long one used to hand the
   * client the FOOT of the next: nothing put the scroll position back, and
   * Continue looked like a jump to the bottom of the page. Back had the same
   * fault in reverse, and both go through the one state change this watches.
   *
   * Keyed on the step number alone, so it fires when the step changes and at
   * no other time — a client reading down the step they are already on is
   * never pulled off it. The preference is read here rather than held in
   * state for the same reason: a hook would add a dependency that could move
   * the page under someone mid-scroll.
   */
  useEffect(() => {
    const el = formScrollRef.current;
    if (!el) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
  }, [currentIntakePage]);

  // Build a set of signed service slugs for condition evaluation
  const signedServiceIds = useMemo(
    () => new Set(selections.map((s) => s.serviceId)),
    [selections],
  );

  // We don't have venue state directly in ProposalContext,
  // so we pass all providers and let the picker filter by type
  // Conditions based on venue_state will show the question when no venue state is known

  // Evaluate whether a question should be visible
  const isQuestionVisible = useCallback(
    (q: IntakeQuestionWithConditions): boolean =>
      questionIsVisible(q, responses, signedServiceIds),
    [signedServiceIds, responses],
  );

  // Get all unique page numbers
  const allPageNumbers = useMemo(
    () =>
      [...new Set(questions.map((q) => q.page_number))].sort((a, b) => a - b),
    [questions],
  );

  // Filter visible questions for the current intake page
  const visibleQuestionsForPage = useMemo(
    () =>
      questions
        .filter(
          (q) => q.page_number === currentIntakePage && isQuestionVisible(q),
        )
        .sort((a, b) => a.sequence - b.sequence),
    [questions, currentIntakePage, isQuestionVisible],
  );

  // Group visible questions by section
  const sections = useMemo(() => {
    const grouped: {
      section: string | null;
      subtitle: string | null;
      sameAs: SameAsConfig | null;
      questions: IntakeQuestionWithConditions[];
    }[] = [];
    let currentSection: string | null | undefined = undefined;

    for (const q of visibleQuestionsForPage) {
      if (q.section !== currentSection) {
        currentSection = q.section;
        grouped.push({
          section: currentSection,
          subtitle: null,
          // The first question of a section carries its "same as" shortcut.
          sameAs: readSameAs(q.config),
          questions: [],
        });
      }
      const group = grouped[grouped.length - 1];
      // The subtitle describes the SECTION, not the question it is stored on,
      // so the first question that carries one wins. Taking it from the first
      // question only would lose the strapline whenever that question is
      // conditioned away.
      if (!group.subtitle && q.section_subtitle) {
        group.subtitle = q.section_subtitle;
      }
      group.questions.push(q);
    }
    return grouped;
  }, [visibleQuestionsForPage]);

  // Check if current page has any visible questions
  // Skip pages with no visible questions
  const hasVisibleContent = visibleQuestionsForPage.length > 0;

  // Find next/prev page with visible content
  const findNextPage = useCallback(
    (dir: 1 | -1): number | null => {
      const currentIdx = allPageNumbers.indexOf(currentIntakePage);
      let nextIdx = currentIdx + dir;
      while (nextIdx >= 0 && nextIdx < allPageNumbers.length) {
        const pageNum = allPageNumbers[nextIdx];
        const pageQuestions = questions.filter(
          (q) => q.page_number === pageNum && isQuestionVisible(q),
        );
        if (pageQuestions.length > 0) return pageNum;
        nextIdx += dir;
      }
      return null;
    },
    [allPageNumbers, currentIntakePage, questions, isQuestionVisible],
  );

  const nextPage = findNextPage(1);
  const prevPage = findNextPage(-1);
  const isFirstPage = prevPage === null;
  const isLastPage = nextPage === null;

  /**
   * The first required question on this page that has not been answered.
   *
   * Pulled out of the check below so a preview can ask the same question
   * without being stopped by the answer.
   */
  function firstUnansweredRequired(): string | null {
    for (const q of visibleQuestionsForPage) {
      if (!q.required) continue;
      if (q.field_type === "static_content") continue;

      // A required question with an EMPTY option set is a dead end: there is
      // nothing to select, so demanding a selection strands the client on the
      // step forever. Skipped questions submit exactly as an unanswered
      // optional one would — nothing is written, nothing is fabricated.
      // A required question that DOES have options still blocks, unchanged.
      if (availableOptionCount(q, providers) === 0) continue;

      const val = responses[q.id];
      if (
        val == null ||
        val === "" ||
        (Array.isArray(val) && val.length === 0)
      ) {
        return q.field_label;
      }
    }
    return null;
  }

  // Validate required fields on current page
  function validateCurrentPage(): boolean {
    const missing = firstUnansweredRequired();
    if (missing) {
      setError(`Please fill in "${missing}"`);
      return false;
    }
    setError("");
    return true;
  }

  /**
   * The server has told us the answers are already in — a second tab got
   * there first, or a double click outran the button. Show the client the
   * finished screen rather than an error they can do nothing about.
   *
   * `status` moves with `completed`, because the stage tracker in the bar
   * reads the record rather than this component: left on `signed`, it put an
   * open circle marked "Onboarding form" under a screen headed "All Done!"
   * until the next page load. The server has already written
   * `intake_complete` by the time either path reaches here, so this is the
   * client catching up with the record, not guessing ahead of it — and a
   * reload reports exactly the same thing.
   */
  function fallIntoLockedState() {
    setCompleted(true);
    setReviewing(false);
    setSaving(false);
    setError("");
    updateProposal({ status: "intake_complete" });
  }

  async function handleSaveAndNavigate(targetPage: number | null) {
    // Nothing writes once the form is locked. The buttons are gone by then;
    // this is the guard behind them.
    if (locked) return;

    /* The agency is reading the form, so the step just turns.

       An earlier draft ran the same validation here. It meant filling in
       every required question on every page before the next page could be
       seen, which is the whole thing a preview is meant to save them from:
       "in order to see my new question I had to test it". So the page turns
       either way, and the note says what a client would have been stopped by,
       which is the part worth knowing. The last step has nowhere left to go
       and submits nothing. */
    if (preview) {
      const missing = firstUnansweredRequired();
      setError(
        missing
          ? `A client could not go on from here until "${missing}" is answered.`
          : "",
      );
      if (targetPage !== null) setCurrentIntakePage(targetPage);
      return;
    }

    if (!validateCurrentPage()) return;

    setSaving(true);
    setError("");

    // Save current page responses
    const pageResponses = visibleQuestionsForPage
      .filter(
        (q) => q.field_type !== "static_content" && responses[q.id] != null,
      )
      .map((q) => ({
        questionId: q.id,
        value: responses[q.id],
      }));

    if (pageResponses.length > 0) {
      const result = await saveIntakeResponses(proposal.id, pageResponses);
      if (result.locked) return fallIntoLockedState();
      if (result.error) {
        setError(`Failed to save: ${result.error}`);
        setSaving(false);
        return;
      }
    }

    if (targetPage !== null) {
      setCurrentIntakePage(targetPage);
    } else {
      // Final page — complete intake
      const result = await completeIntake(proposal.id);
      if (result.locked) return fallIntoLockedState();
      if (result.error) {
        setError(`Failed to complete intake: ${result.error}`);
      } else {
        setCompleted(true);
        setReviewing(false);
        // The third stage ticks on this line, not on the next page load.
        updateProposal({ status: "intake_complete" });
      }
    }

    setSaving(false);
  }

  /**
   * AUTOSAVE, SO HALF A STEP IS NEVER LOST.
   *
   * Answers used to reach the server only when the client pressed Next on a
   * step, and only if that step validated. So someone who typed their name,
   * their bank details and their address, then closed the tab before the end
   * of the step, lost the lot — and came back to an empty form. Reported
   * exactly that way.
   *
   * Every change now schedules a save a second later. The second is there so a
   * name being typed is one write rather than one per keystroke; each new
   * keystroke replaces the pending one.
   *
   * No validation runs here on purpose. A half-typed answer is still worth
   * keeping, and nothing downstream reads these until the client submits.
   * `pendingRef` holds what has changed since the last write, so a save only
   * ever sends the fields that actually moved.
   */
  const pendingRef = useRef<Record<string, unknown>>({});
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushAutosave = useCallback(async () => {
    // Guarded here rather than at each caller: the tab going away flushes
    // too, and a preview must not write on its way out either.
    if (preview) {
      pendingRef.current = {};
      return;
    }
    const pending = pendingRef.current;
    pendingRef.current = {};
    const entries = Object.entries(pending).filter(([, v]) => v != null);
    if (entries.length === 0) return;
    try {
      await saveIntakeResponses(
        proposal.id,
        entries.map(([questionId, value]) => ({ questionId, value })),
      );
    } catch {
      // A failed autosave is not the client's problem: the answer is still in
      // the form, the next change schedules another write, and pressing Next
      // saves the whole step anyway.
    }
  }, [preview, proposal.id]);

  // Whatever is still pending when the tab goes away is written immediately.
  // `visibilitychange` is the reliable one on a phone, where `beforeunload`
  // often never fires at all.
  useEffect(() => {
    const bank = () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
      void flushAutosave();
    };
    document.addEventListener("visibilitychange", bank);
    window.addEventListener("pagehide", bank);
    return () => {
      document.removeEventListener("visibilitychange", bank);
      window.removeEventListener("pagehide", bank);
      bank();
    };
  }, [flushAutosave]);

  function handleChange(questionId: string, val: unknown) {
    setResponses((prev) => ({ ...prev, [questionId]: val }));
    if (error) setError("");

    // Submitted answers are final, so nothing is written after that.
    if (locked || completed) return;
    pendingRef.current[questionId] = val;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => void flushAutosave(), 1000);
  }

  /**
   * Copies the source answers onto the target fields, or clears them again
   * when unticked, so the shortcut is always reversible.
   */
  function applySameAs(cfg: SameAsConfig, on: boolean) {
    // ACROSS PAGES, NOT JUST THIS ONE.
    //
    // This used to look only at the questions on the page in front of the
    // client, so a pair naming a question from an earlier page matched
    // nothing and the tick box did nothing at all. The thing worth copying
    // is usually on an earlier page: "in primary contact have a tick box
    // that says same as director that on tick takes the directors first
    // name and last name". Answers from every page are already held, so the
    // lookup simply has to be as wide as they are.
    const byLabel = new Map(questions.map((q) => [q.field_label, q.id]));

    setResponses((prev) => {
      const next = { ...prev };
      for (const [targetLabel, sourceLabel] of cfg.pairs) {
        const targetId = byLabel.get(targetLabel);
        const sourceId = byLabel.get(sourceLabel);
        if (!targetId || !sourceId) continue;
        next[targetId] = on ? (prev[sourceId] ?? "") : "";
      }
      return next;
    });
    if (error) setError("");
  }

  /* READABLE ON THE RED.
   *
   * "the off white text is very hard to read can you brighten it."
   *
   * This screen is the one place the portal sets small type on the brightest
   * part of the background wash rather than on near-black, and the muted
   * greys that work everywhere else do not survive it. Measured against the
   * brightest red behind them, and against a card face on top of that:
   *
   *   white/40  3.03:1 on a card   <- what the notes were
   *   white/75  6.66:1 on a card
   *   white/80  7.30:1 on a card
   *
   * 4.5:1 is the readable floor for text this size, so the old setting was
   * under it everywhere and well under it on the cards. Every muted line on
   * this screen now clears the floor with room to spare.
   *
   * THE TWO LINKS WERE WORSE THAN THE GREY. Cherry is the portal's accent on
   * near-black; on the red it all but disappears, and both links here sit on
   * red rather than on black:
   *
   *   cherry on a card   1.59:1   <- "Download PDF", at 11px
   *   cherry on the wash 2.75:1   <- "Read back your answers"
   *   rose #f0c9c9       6.92:1 and 11.97:1
   *
   * So both take the rose the rest of the portal already uses for exactly
   * this, on the service slides and in the basket. Same family, readable.
   * The icons inside the cards' circles keep the cherry: they are ornament
   * beside a title that names the card, not something anyone has to read.
   */
  // Completed state. No edit affordance: the only way back in is to read.
  if (locked && !reviewing) {
    /* The end of the journey, and the three things it leaves them with. The
       agreement is dropped rather than shown broken when no document exists;
       the terms and the form answer for themselves, so they always stand. */
    const takeaways = [
      ...(hasContract
        ? [
            {
              href: `/api/contract/by-token/${proposal.token}`,
              Icon: FileSignature,
              label: t("downloadAgreement"),
              note: t("downloadAgreementNote"),
            },
          ]
        : []),
      // THE TERMS CARD IS GONE WHEN THE CONTRACT CARRIES THEM.
      //
      // "Instead of having a separate T&C's sheet once they finish, the
      // contract pdf will have all the full Terms and Conditions below the
      // signature." It does now, so handing them a second copy only invites
      // the question of which one counts. The card survives for the one case
      // the contract cannot answer: terms the agency hosts elsewhere, or a
      // document they uploaded, neither of which is inside the PDF.
      ...(hasContract && agreement.termsKind !== "link" && agreement.termsKind !== "document"
        ? []
        : [
            {
              href: `/api/terms/${proposal.token}`,
              Icon: ScrollText,
              label: t("downloadTerms"),
              note: t("downloadTermsNote"),
              // A page they host opens a website rather than saving a file,
              // and the card should say so.
              external: agreement.termsKind === "link",
            },
          ]),
      {
        href: `/api/intake/${proposal.token}`,
        Icon: ClipboardList,
        label: t("downloadIntake"),
        note: t("downloadIntakeNote"),
      },
    ];

    /* THE BLOCK IS SIZED TO WHAT IS IN IT.

       "Please centre the 'Yours to keep' section. Since the terms and
       conditions are now inside the agreement PDF, we need to align the
       other two."

       Three cards filled a three-column grid. Two cards filled the first two
       columns of it and left a hole on the right, so the pair sat left of
       centre under a rule that still ran the full width. Both now take their
       width from the number of cards, and the column they sit in centres
       them. Nothing here is hard coded to two: a proposal whose terms are a
       page the agency hosts still has three, and still looks right. */
    const takeawayWidth =
      takeaways.length >= 3
        ? "max-w-3xl"
        : takeaways.length === 2
          ? "max-w-xl"
          : "max-w-xs";
    const takeawayCols =
      takeaways.length >= 3
        ? "sm:grid-cols-2 lg:grid-cols-3"
        : takeaways.length === 2
          ? "sm:grid-cols-2"
          : "";

    return (
      <div className="flex h-full flex-col">
        {/* Centred in what the bar leaves it, the way every portal screen is
            centred in what the deck's bars leave. */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-8 text-center">
          <Reveal
            variant="pop"
            index={0}
            className="mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-lyp-cherry/20"
          >
            <Check className="h-8 w-8 text-lyp-cherry" />
          </Reveal>
          <Reveal as="h1" index={1} className="font-heading text-3xl md:text-5xl text-lyp-white">
            {t("doneTitle")}
          </Reveal>
          <Reveal as="p" index={2} className="mt-3 max-w-md font-body text-lyp-white/80">
            {t("doneBody")}
          </Reveal>

          {/* A rule with the heading sitting in it: a break between what has
              happened and what they can take away with them. */}
          <Reveal
            index={3}
            className={`mt-8 flex w-full ${takeawayWidth} items-center gap-4`}
          >
            <span className="h-px flex-1 bg-lyp-white/10" />
            <span className="font-body text-[10px] uppercase tracking-[0.3em] text-lyp-white/75">
              {t("downloadsTitle")}
            </span>
            <span className="h-px flex-1 bg-lyp-white/10" />
          </Reveal>

          <div className={`mt-5 grid w-full ${takeawayWidth} gap-3 ${takeawayCols}`}>
            {takeaways.map((doc, i) => (
              <Reveal key={doc.href} index={4 + i} className="h-full">
                {/* Plain links, so the browser downloads them the way it
                    downloads anything else — no fetch, no spinner, no state.

                    All three open a new tab. The agreement card redirects to
                    the stored file and the terms card can be a page the agency
                    hosts, so in the same tab either one REPLACES the portal —
                    and Back from there drops the client at the start of the
                    journey rather than where they left off. The two that do
                    come back as a download lose nothing by it: a browser
                    handed an attachment never paints the tab it was given. */}
                <a
                  href={doc.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex h-full flex-col items-center gap-2 rounded-xl border border-lyp-white/10 bg-lyp-white/[0.04] px-5 py-5 transition-[background-color,border-color,transform] duration-300 ease-brand hover:-translate-y-0.5 hover:border-lyp-cherry/40 hover:bg-lyp-cherry/[0.08] motion-reduce:transition-none motion-reduce:hover:translate-y-0"
                >
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-lyp-cherry/15 text-lyp-cherry transition-colors duration-300 ease-brand group-hover:bg-lyp-cherry/25 motion-reduce:transition-none">
                    <doc.Icon className="h-4 w-4" />
                  </span>
                  <span className="font-heading text-base text-lyp-white">
                    {doc.label}
                  </span>
                  <span className="font-body text-xs leading-relaxed text-lyp-white/75">
                    {doc.note}
                  </span>
                  <span className="mt-auto inline-flex items-center gap-1.5 pt-2 font-body text-[11px] text-[#f0c9c9]">
                    {doc.external ? (
                      <ExternalLink className="h-3 w-3 transition-transform duration-300 ease-brand group-hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0" />
                    ) : (
                      <Download className="h-3 w-3 transition-transform duration-300 ease-brand group-hover:translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0" />
                    )}
                    {doc.external ? t("openAction") : t("downloadAction")}
                  </span>
                </a>
              </Reveal>
            ))}
          </div>

          {/* Said plainly, once: the answers are in, and a person handles any
              change. No warning colour — nothing has gone wrong. */}
          <Reveal
            as="p"
            index={4 + takeaways.length}
            className="mt-8 flex max-w-md items-start gap-2 font-body text-sm leading-relaxed text-lyp-white/75"
          >
            <Lock className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
            <span>{t("lockedNote")}</span>
          </Reveal>
          <Reveal index={5 + takeaways.length} className="mt-5">
            <button
              type="button"
              onClick={() => {
                setReviewing(true);
                setCurrentIntakePage(1);
              }}
              className="font-body text-sm text-[#f0c9c9] transition-colors duration-300 ease-brand hover:text-[#f0c9c9]/80"
            >
              {t("reviewResponses")}
            </button>
          </Reveal>
        </div>

        {/* No Back and no Continue here — the journey is over — so the tracker
            takes the bar on its own, with all three stages ticked. */}
        <FlowBar>
          <span aria-hidden />
          <FlowProgress />
          <span aria-hidden />
        </FlowBar>
      </div>
    );
  }

  // Skip empty pages automatically on first render
  if (!hasVisibleContent && allPageNumbers.length > 0) {
    // Forwards first, then back: an empty page at the very end has nothing
    // after it, and stopping there left the client on a blank screen.
    const next = findNextPage(1) ?? findNextPage(-1);
    if (next !== null) {
      // Use a timeout to avoid state update during render
      setTimeout(() => setCurrentIntakePage(next), 0);
    }
    return null;
  }

  // Page progress
  const visiblePageNumbers = allPageNumbers.filter((pn) => {
    const pageQuestions = questions.filter(
      (q) => q.page_number === pn && isQuestionVisible(q),
    );
    return pageQuestions.length > 0;
  });
  const currentVisibleIndex = visiblePageNumbers.indexOf(currentIntakePage);
  const totalVisiblePages = visiblePageNumbers.length;

  return (
    <div className="flex h-full flex-col">
      {/* Progress bar */}
      <div className="flex-shrink-0 px-6 pt-6">
        <div className="mb-2 flex items-baseline justify-between gap-4">
          <span className="font-body text-xs text-lyp-white/40">
            {t("stepProgress", {
              current: currentVisibleIndex + 1,
              total: totalVisiblePages,
            })}
          </span>
          {/* The agency's own name for this step, set beside the counter
              rather than above the questions, where the first section's
              heading already sits. Unnamed pages say nothing extra. */}
          {pageTitles[currentIntakePage] && (
            <span className="truncate font-heading text-xs uppercase tracking-[0.18em] text-lyp-white/70">
              {pageTitles[currentIntakePage]}
            </span>
          )}
        </div>
        <div className="h-1 w-full overflow-hidden rounded-full bg-lyp-white/10">
          {/* scaleX rather than width — a transform, so the bar advances on
              the compositor and never triggers layout. */}
          <div
            className="h-1 w-full origin-left rounded-full bg-lyp-cherry transition-transform duration-700 ease-brand motion-reduce:transition-none"
            style={{
              transform: `scaleX(${
                (currentVisibleIndex + 1) / Math.max(totalVisiblePages, 1)
              })`,
            }}
          />
        </div>
      </div>

      {/* Form content */}
      <div
        ref={formScrollRef}
        className="flex-1 overflow-y-auto px-6 py-8 md:px-16 lg:px-24"
      >
        {/* Read-only from here down once the answers are in. A disabled
            fieldset inerts every control inside it in one move, so no field
            component has to remember to check. */}
        {locked && (
          <div className="mx-auto mb-8 max-w-2xl rounded-lg border border-lyp-white/10 bg-lyp-white/5 px-4 py-3">
            <p className="flex items-center gap-2 font-body text-sm text-lyp-white/50">
              <Lock className="h-3.5 w-3.5 flex-shrink-0" />
              {t("reviewBanner")}
            </p>
          </div>
        )}
        {/* `min-w-0` undoes the fieldset's own `min-inline-size: min-content`,
            which would otherwise stop the form narrowing on a phone. */}
        <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
          {/* Keyed on the step number: moving between intake pages remounts
              the stack, so the cascade replays on every step rather than only
              on first load. The running counter `qi` carries the delay ACROSS
              sections, so the form reads as one list, not several. */}
          <div key={currentIntakePage} className="mx-auto max-w-2xl">
            {(() => {
              let qi = 0;
              return sections.map((section, si) => {
                /* A real break between blocks of questions: a rule and a wide
                   gap ABOVE the heading. A rule under the heading only ever
                   underlined it — from the client's side "Meta Digital Ads"
                   read as one more question in the Facebook list. The first
                   section on a step opens the page and needs neither. */
                const breakClass =
                  si === 0
                    ? ""
                    : section.section
                      ? "mt-14 border-t border-lyp-white/10 pt-12"
                      : "mt-8";

                return (
                  <div key={si} className={breakClass}>
                    {section.section && (
                      <Reveal delay={revealDelay(qi++)} className="mb-7">
                        <IntakeSectionHeading
                          section={section.section}
                          subtitle={section.subtitle}
                        />
                      </Reveal>
                    )}
                    {/* Saves retyping details already given just above. */}
                    {section.sameAs && (
                      <Reveal delay={revealDelay(qi++)} className="mb-5">
                        <label className="inline-flex cursor-pointer items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={!!sameAsOn[section.section ?? ""]}
                            onChange={(e) => {
                              const on = e.target.checked;
                              setSameAsOn((prev) => ({
                                ...prev,
                                [section.section ?? ""]: on,
                              }));
                              applySameAs(section.sameAs!, on);
                            }}
                            className="h-4 w-4 cursor-pointer accent-lyp-cherry"
                          />
                          <span className="font-body text-sm text-lyp-white/70">
                            {section.sameAs.label || t("sameAsLabel")}
                          </span>
                        </label>
                      </Reveal>
                    )}

                    <div className="space-y-6">
                      {section.questions.map((q) => {
                        const Component = FIELD_COMPONENTS[q.field_type];
                        if (!Component) return null;

                        return (
                          <Reveal key={q.id} delay={revealDelay(qi++)}>
                            <Component
                              question={q}
                              value={responses[q.id] ?? null}
                              onChange={(val) => handleChange(q.id, val)}
                              providers={providers}
                              disabled={locked}
                            />
                          </Reveal>
                        );
                      })}
                    </div>
                  </div>
                );
              });
            })()}
          </div>
        </fieldset>
      </div>

      {/* Error message */}
      {error && (
        <div className="flex-shrink-0 px-6">
          <div className="portal-reveal portal-reveal-fall mx-auto max-w-2xl rounded-lg bg-lyp-cherry/10 border border-lyp-cherry/30 px-4 py-3">
            <p className="font-body text-sm text-lyp-cherry">{error}</p>
          </div>
        </div>
      )}

      {/* Navigation, with the tracker between the two buttons: the deck's
          bar, rebuilt around this form's own way forward. */}
      <FlowBar>
        {/* No Back on the final step — nothing should compete with Submit
            once the last question is answered. Reading the answers back
            there is no Submit, so Back stays. An empty slot in its place,
            as in the deck's bar, so the tracker does not slide sideways on
            the last step. */}
        {isLastPage && !locked ? (
          <span aria-hidden />
        ) : (
          <button
            type="button"
            onClick={() => {
              if (prevPage !== null) setCurrentIntakePage(prevPage);
            }}
            disabled={isFirstPage || saving}
            // `shrink-0`, as in the deck's bar: the tracker beside it is the
            // thing that gives, never the buttons.
            className="group flex shrink-0 items-center gap-1 font-body text-sm text-lyp-white/60 transition-colors duration-300 ease-brand hover:text-lyp-white disabled:opacity-20"
          >
            <ChevronLeft className="h-4 w-4 transition-transform duration-300 ease-brand group-hover:-translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" />
            {t("backButton")}
          </button>
        )}

        <FlowProgress />

        {/* Locked, this button only turns pages and then closes the read —
            it never saves, and there is no second Submit to press. */}
        <button
          type="button"
          onClick={() => {
            if (!locked) {
              handleSaveAndNavigate(isLastPage ? null : nextPage);
              return;
            }
            if (isLastPage) setReviewing(false);
            else if (nextPage !== null) setCurrentIntakePage(nextPage);
          }}
          disabled={saving}
          className="group flex shrink-0 items-center gap-2 rounded-lg bg-lyp-cherry px-6 py-2.5 font-body text-sm font-semibold text-lyp-white transition-[background-color,transform] duration-300 ease-brand hover:bg-lyp-cherry/90 active:scale-[0.97] disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {isLastPage
            ? t(locked ? "reviewDone" : "submitButton")
            : t("continueButton")}
          {!isLastPage && (
            <ChevronRight className="h-4 w-4 transition-transform duration-300 ease-brand group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" />
          )}
        </button>
      </FlowBar>
    </div>
  );
}
