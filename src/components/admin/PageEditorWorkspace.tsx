"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, Monitor, Smartphone } from "lucide-react";
import {
  ContentBlocksEditor,
  type PlatformLogo,
} from "@/components/admin/ContentBlocksEditor";
import { PageSettingsForm } from "@/components/admin/PageSettingsForm";
import { PageLayoutPicker } from "@/components/admin/PageLayoutPicker";
import {
  inferPageLayout,
  type BlockKind,
  type PageLayout,
} from "@/lib/page-layouts";
import PageTitleForm from "@/components/admin/PageTitleForm";
import { PREVIEW_MESSAGE } from "@/components/admin/PagePreviewSurface";
import PageWordingForm from "@/components/admin/PageWordingForm";
import PageOfferPanel, {
  type AttachableService,
  type OfferService,
} from "@/components/admin/PageOfferPanel";
import ServiceTextEditor from "@/components/admin/ServiceTextEditor";
import { copyKindsForPage, type CopyOverrides } from "@/lib/portal-copy";

const EASE = "ease-brand";

type Block = {
  id: string;
  type: string | null;
  content: unknown;
  sequence: number | null;
  placement?: "above" | "below" | null;
};

type Props = {
  pageId: string;
  initialTitle: string;
  initialSlug: string;
  initialImage: string | null;
  initialPosition: string;
  initialLayout: PageLayout | null;
  initialBlocks: Block[];
  initialCopy: CopyOverrides;
  isServicePage: boolean;
  serviceId: string | null;
  serviceSlug: string | null;
  /** The service's own name, which the slide shows instead of the page title. */
  serviceName?: string | null;
  /** The attached service's price, charge period and terms, edited in place. */
  offerService: OfferService | null;
  /** The catalogue, so a page with nothing on it can attach one from here. */
  attachableServices: AttachableService[];
  /** Platform logos already on other service slides, offered as one-click choices. */
  platformLogos?: PlatformLogo[];
};

/** The slide is designed for a wide screen; the frame renders at that size
 *  and is scaled down to fit the column, so proportions stay honest. */
const FRAME_SIZE = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 430, height: 860 },
};

export default function PageEditorWorkspace({
  pageId,
  initialTitle,
  initialSlug,
  initialImage,
  initialPosition,
  initialLayout,
  initialBlocks,
  initialCopy,
  isServicePage,
  serviceId,
  serviceSlug,
  serviceName,
  offerService,
  attachableServices,
  platformLogos = [],
}: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [scale, setScale] = useState(0.4);
  // Service text isn't part of the posted draft, so saving it reloads the frame.
  const [frameKey, setFrameKey] = useState(0);
  const [hasResultsBlock, setHasResultsBlock] = useState(() =>
    initialBlocks.some((b) => b.type === "results"),
  );

  // Adding a results block brings its wording group with it.
  const copyKinds = useMemo(
    () =>
      copyKindsForPage({
        slug: initialSlug,
        type: isServicePage ? "service" : "content",
        hasResultsBlock,
      }),
    [initialSlug, isServicePage, hasResultsBlock],
  );

  /**
   * The blocks as they stand, for the layout picker.
   *
   * They also live in the ref below, but the picker has to redraw as blocks
   * come and go: it says which of them the chosen layout actually draws, and
   * a stale answer there is worse than none.
   */
  const [draftBlocks, setDraftBlocks] = useState<Block[]>(initialBlocks);

  const draftBlockKinds = useMemo(
    () =>
      draftBlocks
        .map((b) => b.type)
        .filter((t): t is BlockKind => Boolean(t)),
    [draftBlocks],
  );

  /**
   * What this page would be without a choice, worked out exactly as the
   * portal does it, so an unpicked page shows the shape it really has.
   */
  const inferredLayout = useMemo(() => {
    const IMAGE_LIST = ["media_carousel", "collage", "logos", "image"];
    const hasShowcaseImagery =
      Boolean(initialImage) ||
      draftBlocks.some((b) => {
        if (!b.type || !IMAGE_LIST.includes(b.type)) return false;
        if (Array.isArray(b.content)) return b.content.length > 0;
        return typeof b.content === "string" && b.content.trim().length > 0;
      });
    return inferPageLayout({ kinds: draftBlockKinds, hasShowcaseImagery });
  }, [draftBlocks, draftBlockKinds, initialImage]);

  // The draft lives here so the three editors below can each own their own
  // fields while the preview sees the page as a whole.
  const draftRef = useRef({
    title: initialTitle,
    featuredImage: initialImage,
    imagePosition: initialPosition,
    contentBlocks: initialBlocks,
    copy: initialCopy,
  });

  const post = useCallback(() => {
    if (!ready) return;
    frameRef.current?.contentWindow?.postMessage(
      { type: PREVIEW_MESSAGE, draft: draftRef.current },
      window.location.origin,
    );
  }, [ready]);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === `${PREVIEW_MESSAGE}:ready`) setReady(true);
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  // Send the current draft as soon as the frame says it is listening.
  useEffect(() => {
    if (ready) post();
  }, [ready, post]);

  const frame = FRAME_SIZE[device];

  // Scale the frame to whatever width the column actually has.
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;

    const measure = () => {
      const available = shell.clientWidth;
      if (available > 0) setScale(Math.min(available / frame.width, 1));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [frame.width]);

  const handleTitle = useCallback(
    (title: string) => {
      draftRef.current = { ...draftRef.current, title };
      post();
    },
    [post],
  );

  const handleSettings = useCallback(
    (draft: { featuredImage: string | null; imagePosition: string }) => {
      draftRef.current = { ...draftRef.current, ...draft };
      post();
    },
    [post],
  );

  const handleBlocks = useCallback(
    (contentBlocks: Block[]) => {
      draftRef.current = { ...draftRef.current, contentBlocks };
      setDraftBlocks(contentBlocks);
      setHasResultsBlock(contentBlocks.some((b) => b.type === "results"));
      post();
    },
    [post],
  );

  const handleCopy = useCallback(
    (copy: CopyOverrides) => {
      draftRef.current = { ...draftRef.current, copy };
      post();
    },
    [post],
  );

  const reloadPreview = useCallback(() => {
    // The reloaded frame announces itself again, which re-sends the draft.
    setReady(false);
    setFrameKey((key) => key + 1);
  }, []);

  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      {/* ─────────────── Editor ─────────────── */}
      <div className="min-w-0 space-y-6">
        <section
          className="animate-rise rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6"
          style={{ animationDelay: "140ms" }}
        >
          <PageTitleForm
            pageId={pageId}
            initialTitle={initialTitle}
            initialSlug={initialSlug}
            serviceId={serviceId ?? undefined}
            initialServiceName={serviceName ?? undefined}
            onDraftChange={handleTitle}
          />
        </section>

        <section
          className="animate-rise rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6"
          style={{ animationDelay: "180ms" }}
        >
          <PageSettingsForm
            pageId={pageId}
            initialImage={initialImage}
            initialPosition={initialPosition}
            onDraftChange={handleSettings}
          />
        </section>

        {/* The shape of the page, picked rather than guessed. It sits right
            under the image settings because it decides whether those settings
            do anything, and above the blocks because it decides which of
            those draw. */}
        <section
          className="animate-rise rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6"
          style={{ animationDelay: "195ms" }}
        >
          <PageLayoutPicker
            pageId={pageId}
            initialLayout={initialLayout}
            inferredLayout={inferredLayout}
            blockKinds={draftBlockKinds}
            isServicePage={isServicePage}
            onSaved={reloadPreview}
          />
        </section>

        {/* THE ORDER SOMEONE BUILDS A PAGE IN.
            Words first, then what the service includes, then what it costs:
            "content block should be above price followed by inclusions
            followed by price". The price used to sit above both, which asked
            for the number before there was anything to put a number on. */}
        <section
          className="animate-rise rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6"
          style={{ animationDelay: "210ms" }}
        >
          <ContentBlocksEditor
            pageId={pageId}
            initialBlocks={initialBlocks}
            onDraftChange={handleBlocks}
            isServicePage={isServicePage}
            platformLogos={platformLogos}
          />
        </section>

        {/* TWO CARDS, EACH WITH ONE JOB.
            These were briefly one card, to cut the count down. That made a
            1851px card holding the charging, the price, the terms and all
            three lists, which is harder to read than two of anything. What
            made the editor heavy was the explaining, not the dividing, so
            the prose went and the split stayed. */}
        {isServicePage && serviceSlug && (
          <section
            className="animate-rise rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6"
            style={{ animationDelay: "215ms" }}
          >
            <h2 className="font-heading text-[15px] font-bold tracking-[-0.01em] text-lyp-black">
              What&rsquo;s On The Slide
            </h2>
            <div className="mt-5">
              <ServiceTextEditor
                serviceSlug={serviceSlug}
                onSaved={reloadPreview}
              />
            </div>
            <Link
              href={`/admin/services/${serviceSlug}`}
              title="Open the full service record, with discounts and sequence"
              className={`mt-4 inline-flex items-center gap-2 rounded-full border border-[#EFE6E6] bg-lyp-white px-4 py-2 font-body text-[12.5px] font-semibold text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985]`}
            >
              Discounts and sequence
              <ExternalLink strokeWidth={1.5} className="h-3.5 w-3.5" />
            </Link>
          </section>
        )}

        {/* Shown whether or not a service is attached. A page with nothing on
            it used to show no pricing at all and no hint that pricing lived
            on a service record, which is how a page shipped with no price and
            no way for a client to pick it. */}
        <section
          className="animate-rise rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6"
          style={{ animationDelay: "225ms" }}
        >
          <PageOfferPanel
            pageId={pageId}
            pageTitle={initialTitle}
            pageSlug={initialSlug}
            service={offerService}
            services={attachableServices}
            onChanged={reloadPreview}
          />
        </section>

        {/* Kept mounted while empty, so removing and re-adding a results block
            doesn't reset the form to stale saved wording. */}
        <section
          hidden={copyKinds.length === 0}
          className="animate-rise rounded-2xl border border-[#EFE6E6] bg-lyp-white p-6"
          style={{ animationDelay: "240ms" }}
        >
          <PageWordingForm
            pageId={pageId}
            kinds={copyKinds}
            initialCopy={initialCopy}
            onDraftChange={handleCopy}
          />
        </section>

      </div>

      {/* ─────────────── Live preview ─────────────── */}
      <div
        className="animate-rise xl:sticky xl:top-8"
        style={{ animationDelay: "180ms" }}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="h-px w-5 bg-lyp-cherry/30" />
            <span className="font-body text-[10px] font-medium uppercase tracking-[0.28em] text-lyp-cherry/70">
              Live Preview
            </span>
          </div>

          <div className="flex items-center gap-1 rounded-full border border-[#EFE6E6] bg-lyp-white p-1">
            {(["desktop", "mobile"] as const).map((option) => {
              const Icon = option === "desktop" ? Monitor : Smartphone;
              const active = device === option;
              return (
                <button
                  key={option}
                  type="button"
                  onClick={() => setDevice(option)}
                  aria-label={`${option} preview`}
                  aria-pressed={active}
                  title={
                    option === "desktop"
                      ? "Preview this page at desktop size"
                      : "Preview this page at phone size"
                  }
                  className={`rounded-full p-1.5 transition-colors duration-500 ${EASE} ${
                    active
                      ? "bg-lyp-cherry/[0.08] text-lyp-cherry"
                      : "text-[#867474] hover:text-lyp-black"
                  }`}
                >
                  <Icon strokeWidth={1.5} className="h-4 w-4" />
                </button>
              );
            })}
          </div>
        </div>

        <div
          ref={shellRef}
          className="overflow-hidden rounded-2xl border border-[#EFE6E6] bg-[#050203]"
          style={{ height: frame.height * scale }}
        >
          <iframe
            key={frameKey}
            ref={frameRef}
            src={`/admin/pages/${pageId}/preview`}
            title="Live preview of this page"
            className="origin-top-left border-0"
            style={{
              width: frame.width,
              height: frame.height,
              transform: `scale(${scale})`,
            }}
          />
        </div>

        <p className="mt-3 font-body text-[11px] leading-relaxed text-[#867474]">
          Exactly what the client sees, updating as you type. Sample client
          details stand in for the real ones.
        </p>
      </div>
    </div>
  );
}
