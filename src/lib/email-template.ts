/**
 * THE EMAILS, OWNED BY THE AGENCY RATHER THAN BURIED IN MAKE.
 *
 * Every one of these used to be a block of HTML inside a Make module, so
 * changing a sentence meant opening a scenario, finding the right module and
 * editing raw markup with the merge variables written as `{{1.contact.email}}`.
 *
 * They are rows now. Make asks this app for the finished article at send
 * time, so what the agency types is what the client reads.
 */

/** What the agency may type in double braces. Anything else is left alone. */
export const PLACEHOLDER_LABELS: Record<string, string> = {
  first_name: "The client's first name",
  last_name: "The client's last name",
  client_email: "The client's email address",
  business_name: "The venue or business name",
  venue_address: "The venue's address",
  portal_url: "Their own link to the proposal",
  intake_url: "Their onboarding form",
  contract_url: "The signed contract PDF",
  sign_off_url: "Where the team signs the client off. Never send to a client.",
  signed_at: "When they signed",
  total: "The contract total",
  currency: "The currency, normally AUD",
  // The chase emails only.
  outstanding_step:
    "What they still have to do, in words. Fills in as \"your agreement\" or \"your onboarding form\".",
  rep_name: "The first name of whoever is looking after them",
  unsubscribe_url: "Where they go to stop these reminders. Chase emails only.",
};

/**
 * Put the real values into the text.
 *
 * A placeholder with nothing behind it becomes an empty string rather than
 * being left on screen. A client reading "Hi {{first_name}}," is worse than
 * a client reading "Hi ,", and both are worse than the team noticing, which
 * is what the preview in the editor is for.
 */
export function renderTemplate(
  text: string,
  values: Record<string, unknown>,
): string {
  return text.replace(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/gi, (whole, name) => {
    const key = String(name).toLowerCase();
    if (!(key in values)) return whole;
    const v = values[key];
    return v === null || v === undefined ? "" : String(v);
  });
}

/**
 * STRIP ANYTHING THAT IS NOT EMAIL CONTENT.
 *
 * The editor is behind a login, so this is not guarding against the agency.
 * It guards against what gets pasted in: copying from a web page or a Google
 * Doc drags in scripts, event handlers, comments and `style` blocks, and an
 * email client will either choke on them or quietly strip them in a way that
 * mangles the layout. Better to take them out here, where it is visible.
 *
 * An allowlist rather than a blocklist, because a blocklist is a list of the
 * attacks somebody has already thought of.
 */
const ALLOWED_TAGS = new Set([
  "p", "br", "div", "span", "strong", "b", "em", "i", "u", "s",
  "ul", "ol", "li", "a", "h1", "h2", "h3", "h4", "h5", "h6",
  "blockquote", "table", "thead", "tbody", "tr", "td", "th",
  "img", "hr",
]);

const ALLOWED_ATTRS = new Set([
  "href", "src", "alt", "title", "style", "width", "height",
  "align", "valign", "colspan", "rowspan", "cellpadding", "cellspacing",
  "border", "target", "rel",
]);

export function sanitiseEmailHtml(html: string): string {
  let out = html;

  // Whole elements whose content is never email content.
  out = out.replace(
    /<\s*(script|style|iframe|object|embed|form|input|button|link|meta|base)\b[\s\S]*?<\s*\/\s*\1\s*>/gi,
    "",
  );
  out = out.replace(
    /<\s*(script|style|iframe|object|embed|form|input|button|link|meta|base)\b[^>]*\/?>/gi,
    "",
  );
  out = out.replace(/<!--[\s\S]*?-->/g, "");

  // Then every remaining tag, attribute by attribute.
  out = out.replace(
    /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g,
    (whole, closing: string, rawTag: string, rawAttrs: string, selfClose: string) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) return "";
      if (closing) return `</${tag}>`;

      const kept: string[] = [];
      const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
      let m: RegExpExecArray | null;
      while ((m = attrRe.exec(rawAttrs)) !== null) {
        const name = m[1].toLowerCase();
        const value = m[3] ?? m[4] ?? m[5] ?? "";
        // `on*` is every inline handler in one rule.
        if (name.startsWith("on")) continue;
        if (!ALLOWED_ATTRS.has(name)) continue;
        // A link that runs code is not a link.
        if (
          (name === "href" || name === "src") &&
          /^\s*(javascript|data|vbscript):/i.test(value)
        ) {
          continue;
        }
        if (name === "style" && /expression\s*\(|javascript:/i.test(value)) continue;
        kept.push(`${name}="${value.replace(/"/g, "&quot;")}"`);
      }
      const attrs = kept.length ? " " + kept.join(" ") : "";
      return `<${tag}${attrs}${selfClose ? " /" : ""}>`;
    },
  );

  return out;
}

/**
 * ONE FONT, ON EVERY EMAIL, AND THE SAME ONE THE EDITOR SHOWS.
 *
 * "They have multiple fonts, but then fonts can't be edited from the bar."
 *
 * Seven of the eight emails were stored inside a wrapper that sets Arial.
 * One was not, so it arrived in whatever the reader's mail app felt like.
 * And the wrapper lived in the text the agency edits, so selecting all and
 * typing over it would have taken the font away without anybody noticing.
 *
 * The font is applied here now, at the moment an email is put together, to
 * every email, whatever is or is not in the stored text. The editor and the
 * preview use the same stack through the `email-body` class in globals.css,
 * so the three cannot drift apart.
 */
export const EMAIL_FONT_STACK = "Arial,Helvetica,sans-serif";

const EMAIL_WRAPPER_STYLE = `font-family:${EMAIL_FONT_STACK};font-size:15px;line-height:1.6;color:#1a1a1a`;

export function withEmailFont(html: string): string {
  const body = html.trim();
  // Already wrapped, by us or by the text as it was first written. Wrapping
  // it twice would be harmless but untidy.
  if (/^<div\b[^>]*\bstyle="[^"]*font-family:[^"]*"[^>]*>[\s\S]*<\/div>$/i.test(body)) {
    return body;
  }
  return `<div style="${EMAIL_WRAPPER_STYLE}">${body}</div>`;
}

