"use client";

import { HIDDEN_BLOCK_KINDS } from "@/lib/page-layouts";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Plus,
  Trash2,
  GripVertical,
  ArrowUp,
  ArrowDown,
  Loader2,
  Pencil,
  X,
  Check,
  Images,
  Layers,
} from "lucide-react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  upsertContentBlock,
  deleteContentBlock,
} from "@/server-actions/pages";
import MediaLibraryModal from "./MediaLibraryModal";
import { useAutosave } from "@/hooks/use-autosave";
import SaveStatusBadge from "@/components/admin/SaveStatusBadge";
import toast from "react-hot-toast";

const EASE = "ease-brand";

const BLOCK_TYPES = ["heading", "subheading", "paragraph", "list", "image", "logos", "media_carousel", "collage", "results", "offset_image", "custom"] as const;
type BlockType = (typeof BLOCK_TYPES)[number];

/** Block types whose content is stored as a `{ url, alt }[]` and edited with LogosEditor. */
const IMAGE_LIST_TYPES = ["logos", "media_carousel", "collage", "results", "offset_image"] as const;

/** Image-list types that also carry a per-item body of copy in `text`. */
const withCopy = (t: string | null) => t === "results";
const isImageListType = (t: string | null): boolean =>
  IMAGE_LIST_TYPES.includes(t as (typeof IMAGE_LIST_TYPES)[number]);

const addLabelFor = (t: string | null) =>
  t === "media_carousel"
    ? "Add media"
    : t === "collage" || t === "offset_image"
    ? "Add image"
    : t === "results"
    ? "Add result"
    : "Add logo";

/* -------------------------------------------------------------------------
   WHAT SIZE TO UPLOAD.

   Every number below is twice the largest size the portal actually draws that
   picture at, because screens go up to 2x:

   - image           SIZES.bodyImage: 730px wide inside the 7/12 text column.
   - logos           h-16, so 64px tall and ~200px of artwork wide.
   - media_carousel  a device column in the showcase row: ~450px wide,
                     max-h-[60vh] tall, portrait.
   - collage         a square tile capped at max-w-[10rem], 160px.
   - results         the circular client mark: h-16, h-20 on tall screens.
   - offset_image    62% x 82% of a 24rem portrait stage, about 240 x 420px.
   ------------------------------------------------------------------------- */
const IMAGE_SIZE_HINTS: Record<string, string> = {
  image: "Recommended 1600px wide (JPG or PNG)",
  logos: "Recommended 400 x 160px (transparent PNG)",
  media_carousel: "Recommended 900 x 1600px (portrait, PNG)",
  collage: "Recommended 400 x 400px (square, JPG or PNG)",
  results: "Recommended 320 x 320px (square, JPG or PNG)",
  offset_image: "Recommended 480 x 840px (portrait, PNG)",
};

const sizeHintFor = (t: string | null) => IMAGE_SIZE_HINTS[t ?? ""];

const imageListLabel = (t: string | null) =>
  t === "media_carousel"
    ? "Carousel images with alt text"
    : t === "collage"
    ? "Collage images with alt text. Shown as a row (4 across on desktop, 2 on mobile)"
    : t === "results"
    ? "Client results. A circular logo plus the result copy, laid out two across on desktop"
    : t === "offset_image"
    ? "Sits over this page's featured image to form the offset pair on the right. Add one image; the featured image is the other half."
    : "Logo images with alt text";

interface LogoItem { url: string; alt: string; text?: string }

/** A logo already used on a service slide, offered as a one-click choice. */
export interface PlatformLogo { url: string; alt: string }

/** Where a text block sits on a service slide. Null or missing is below. */
type Placement = "above" | "below";

interface Block {
  id: string;
  type: string | null;
  content: unknown;
  sequence: number | null;
  placement?: Placement | null;
}

interface ContentBlocksEditorProps {
  pageId: string;
  initialBlocks: Block[];
  /**
   * Fires on every keystroke with the blocks as they would render, including
   * the block currently being edited and any unsaved new one, so a live
   * preview shows the typing rather than the last save.
   */
  onDraftChange?: (blocks: Block[]) => void;
  /**
   * A service slide draws its text beside what's included, so only there can
   * a text block be put above or below it.
   */
  isServicePage?: boolean;
  /** Logos already on other service slides. Service pages only. */
  platformLogos?: PlatformLogo[];
}

/**
 * The blocks a service slide draws in its text column, beside what's
 * included. Pictures and logos go to the right or the foot, so they have no
 * above or below.
 */
const TEXT_COLUMN_TYPES = ["heading", "subheading", "paragraph", "list", "results", "custom"];
const isTextColumnType = (t: string | null) => TEXT_COLUMN_TYPES.includes(t ?? "");

const asPlacement = (p: unknown): Placement => (p === "above" ? "above" : "below");

/** Two logos are the same platform if they share a file or a name. */
const sameLogo = (a: LogoItem, b: LogoItem) =>
  a.url === b.url ||
  (!!a.alt?.trim() && a.alt.trim().toLowerCase() === b.alt?.trim().toLowerCase());

/**
 * ABOVE OR BELOW WHAT'S INCLUDED.
 *
 * "When editing a page, how can I add the text on top of the inclusions?"
 * Text on a service slide always sat under the list, and nothing said so. Two
 * plain buttons, shown on the block itself, so the choice is in front of her
 * rather than behind an Edit button.
 */
function PlacementChoice({ value, onChange, disabled = false }: { value: Placement; onChange: (v: Placement) => void; disabled?: boolean }) {
  const options: { key: Placement; label: string }[] = [
    { key: "above", label: "Above what\u2019s included" },
    { key: "below", label: "Below what\u2019s included" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-body text-[11.5px] text-[#867474]">Show this text</span>
      <div role="radiogroup" aria-label="Where this text shows on the slide" className="inline-flex rounded-full border border-[#EFE6E6] bg-lyp-white p-0.5">
        {options.map((o) => {
          const active = value === o.key;
          return (
            <button
              key={o.key}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => { if (!active) onChange(o.key); }}
              title={o.key === "above" ? "Show this text above the list of what's included" : "Show this text below the list of what's included"}
              className={`whitespace-nowrap rounded-full px-3 py-1 font-body text-[11.5px] font-medium transition-colors duration-500 ${EASE} disabled:cursor-not-allowed disabled:opacity-50 ${
                active ? "bg-lyp-cherry/[0.08] text-lyp-cherry" : "text-[#6B5A5A] hover:text-lyp-cherry"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The name on a logo button. Stored names are kept as they are; only the
 * spelling on screen is fixed, so "Tiktok" reads as the brand writes it.
 */
function logoDisplayName(alt: string | null | undefined): string {
  const name = alt?.trim() || "Logo";
  return name.toLowerCase() === "tiktok" ? "TikTok" : name;
}

/**
 * PLATFORM LOGOS, ONE CLICK EACH.
 *
 * "For the Social Media Management services I want to add the logos, same as
 * Meta Ads has. How can we do it?" Meta's logos were always just a Logos
 * block, but nothing on a service page said so. This lists the logos already
 * on other service slides; a click puts one on this slide or takes it off.
 */
function PlatformLogosPicker({ logos, isOn, onToggle, disabled, note }: { logos: PlatformLogo[]; isOn: (l: PlatformLogo) => boolean; onToggle: (l: PlatformLogo) => void; disabled: boolean; note?: string }) {
  return (
    <div className="space-y-3 rounded-2xl border border-[#EFE6E6] bg-[#FBF8F8] p-4">
      <div>
        <p className={captionClasses}>Platform logos</p>
        <p className="mt-1.5 font-body text-[12px] leading-relaxed text-[#6B5A5A]">
          Click a logo to show it on this slide. Click it again to take it off.
          They show small, the same as on Meta Digital Ads.
        </p>
      </div>
      <div className="flex flex-wrap gap-2.5">
        {logos.map((logo) => {
          const on = isOn(logo);
          const name = logoDisplayName(logo.alt);
          return (
            <button
              key={logo.url}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onToggle(logo)}
              title={on ? `Take the ${name} logo off this slide` : `Show the ${name} logo on this slide`}
              className={`inline-flex items-center gap-2.5 rounded-full border py-1.5 pl-1.5 pr-4 font-body text-[12.5px] font-medium transition-all duration-500 ${EASE} disabled:cursor-not-allowed disabled:opacity-50 ${
                on
                  ? "border-lyp-cherry/40 bg-lyp-cherry/[0.06] text-lyp-cherry"
                  : "border-[#EFE6E6] bg-lyp-white text-[#6B5A5A] hover:border-lyp-cherry/25 hover:text-lyp-cherry"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={logo.url} alt="" className="h-7 w-7 flex-shrink-0 object-contain" />
              {name}
              {on && <Check strokeWidth={2} className="h-3.5 w-3.5" />}
            </button>
          );
        })}
      </div>
      <p className="font-body text-[11px] leading-relaxed text-[#9C8C8C]">
        {note ?? "Need a different logo? Press Add Block, choose Logos, then add it from the library."}
      </p>
    </div>
  );
}

const ic =
  `w-full rounded-2xl border border-[#EFE6E6] bg-[#FBF8F8] px-4 py-2.5 font-body text-[13px] text-lyp-black outline-none transition-all duration-500 ${EASE} placeholder:text-[#9C8C8C] focus:border-lyp-cherry/30 focus:bg-lyp-white focus:shadow-[0_0_0_4px_rgba(178,38,38,0.07)]`;

const captionClasses =
  "block font-body text-[10px] font-medium uppercase tracking-[0.22em] text-[#867474]";

const ghostButtonClasses =
  `flex items-center gap-1.5 font-body text-[12.5px] font-medium text-[#6B5A5A] transition-colors duration-500 ${EASE} hover:text-lyp-cherry`;

function contentToString(content: unknown, type?: string | null): string {
  if (isImageListType(type ?? null) && Array.isArray(content)) {
    return (content as LogoItem[]).map((l) => l.text || l.alt || l.url).join(", ");
  }
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.join("\n");
  if (content == null) return "";
  return JSON.stringify(content, null, 2);
}

function stringToContent(type: string | null, raw: string): unknown {
  if (type === "list") return raw.split("\n").filter((l) => l.trim() !== "");
  if (type === "custom") {
    try { return JSON.parse(raw); } catch { return raw; }
  }
  return raw;
}

const typeLabel = (t: string | null) =>
  ({ heading: "Heading", subheading: "Subheading", paragraph: "Paragraph", list: "List", image: "Image", logos: "Logos", media_carousel: "Media Carousel", collage: "Image Collage", results: "Client Results", offset_image: "Offset Image", custom: "Custom" }[t ?? ""] ?? t ?? "unknown");

/** Muted tonal pills. Saturated Tailwind defaults read cheap next to the brand. */
const typeBadge = (t: string | null) =>
  ({ heading: "bg-[#F1EDF5] text-[#6E5B84]", subheading: "bg-[#F4F0F8] text-[#7B6A8E]", paragraph: "bg-[#F2EDED] text-[#6B5A5A]", list: "bg-[#EDF1F7] text-[#5B7394]", image: "bg-[#E9F2EC] text-[#4A7A5C]", logos: "bg-[#F7EDF1] text-[#8A5B72]", media_carousel: "bg-[#E7F0F0] text-[#4F7B7B]", collage: "bg-[#F9EFE4] text-[#916338]", results: "bg-[#EBF1E8] text-[#5C7A4A]", offset_image: "bg-[#ECEDF7] text-[#5F5F94]", custom: "bg-[#FBF3E3] text-[#9A7B2E]" }[t ?? ""] ?? "bg-[#F2EDED] text-[#6B5A5A]");

function BlockTextarea({ type, value, onChange }: { type: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={captionClasses}>
        {type === "list" ? "One item per line" : `${typeLabel(type)} content`}
      </label>
      <textarea id={id} value={value} onChange={(e) => onChange(e.target.value)}
        rows={type === "heading" || type === "subheading" ? 2 : 5} className={`${ic} mt-2`}
        placeholder={type === "custom" ? "JSON or plain text" : `Enter ${type} content...`} />
    </div>
  );
}

function ImageUploadEditor({ value, onChange, sizeHint }: { value: string; onChange: (v: string) => void; sizeHint?: string }) {
  const [libraryOpen, setLibraryOpen] = useState(false);

  return (
    <div className="space-y-2.5">
      <p className={captionClasses}>Block image</p>
      {sizeHint && (
        <p className="font-body text-[11px] text-[#867474]">{sizeHint}</p>
      )}
      {value ? (
        <div className="space-y-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt="Block image" className="max-h-48 w-auto max-w-xs rounded-xl object-contain" />
          <div className="flex items-center gap-4">
            <button onClick={() => setLibraryOpen(true)} className={ghostButtonClasses} title="Choose a different image from the library">
              <Images strokeWidth={1.5} className="h-4 w-4" /> Replace
            </button>
            <button
              title="Remove this image from the block"
              onClick={() => onChange("")}
              className={`flex items-center gap-1.5 font-body text-[12.5px] font-medium text-[#867474] transition-colors duration-500 ${EASE} hover:text-lyp-cherry`}
            >
              <Trash2 strokeWidth={1.5} className="h-4 w-4" /> Remove
            </button>
          </div>
        </div>
      ) : (
        <button onClick={() => setLibraryOpen(true)}
          title="Choose an image from the library"
          className={`flex h-32 w-full max-w-xs flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#EFE6E6] bg-[#FBF8F8] text-[#867474] transition-all duration-500 ${EASE} hover:border-lyp-cherry/30 hover:text-lyp-cherry`}>
          <Images strokeWidth={1.25} className="h-6 w-6" />
          <span className="font-body text-[13px]">Choose from library</span>
        </button>
      )}

      <MediaLibraryModal
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        onSelect={onChange}
        title="Block Image"
        hint={sizeHint}
      />
    </div>
  );
}

function TypeSelect({ value, onChange }: { value: BlockType; onChange: (v: BlockType) => void }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as BlockType)}
      aria-label="Block type"
      className={ic + " w-44"}
    >
      {/* `custom` takes raw JSON and falls back to plain text. That is an
          escape hatch for us, not a choice to put in front of the agency, so
          it is only listed when a block is already using it. */}
      {BLOCK_TYPES.filter(
        (t) => !HIDDEN_BLOCK_KINDS.includes(t) || t === value,
      ).map((t) => (
        <option key={t} value={t}>
          {typeLabel(t)}
        </option>
      ))}
    </select>
  );
}
/**
 * Editor for every `{ url, alt }[]` block type.
 *
 * `showText` adds a per-row multi-line field for the `text` property, which is
 * what the `results` block stores alongside each client logo. Every other
 * image-list type leaves `text` untouched.
 */
function LogosEditor({ logos, onChange, addLabel = "Add logo", label = "Logo images with alt text", showText = false, sizeHint }: { logos: LogoItem[]; onChange: (v: LogoItem[]) => void; addLabel?: string; label?: string; showText?: boolean; sizeHint?: string }) {
  // null = closed. A number replaces that row's image; "add" appends a new
  // row per image chosen, so several can be added in one visit.
  const [library, setLibrary] = useState<number | "add" | null>(null);

  // The modal fires onSelect once per image. Appending from a ref rather than
  // from `logos` avoids each call overwriting the previous one's result, since
  // the prop has not re-rendered yet between calls.
  const pendingRef = useRef<LogoItem[] | null>(null);

  const handlePick = (url: string) => {
    if (library === "add") {
      const base = pendingRef.current ?? logos;
      const next = [...base, showText ? { url, alt: "", text: "" } : { url, alt: "" }];
      pendingRef.current = next;
      onChange(next);
      return;
    }
    if (library === null) return;
    const updated = [...logos];
    updated[library] = { ...updated[library], url };
    onChange(updated);
  };

  const addRow = () => onChange([...logos, showText ? { url: "", alt: "", text: "" } : { url: "", alt: "" }]);
  const removeRow = (i: number) => onChange(logos.filter((_, j) => j !== i));
  const updateField = (i: number, field: "alt" | "text", value: string) => {
    const updated = [...logos];
    updated[i] = { ...updated[i], [field]: value };
    onChange(updated);
  };

  return (
    <div className="space-y-3">
      <div>
        <p className="font-body text-[12px] leading-relaxed text-[#6B5A5A]">{label}</p>
        {sizeHint && (
          <p className="mt-1 font-body text-[11px] text-[#867474]">{sizeHint}</p>
        )}
      </div>
      {logos.map((logo, i) => (
        <div key={i} className={`flex gap-3 rounded-2xl border border-[#EFE6E6] bg-lyp-white p-2.5 ${showText ? "items-start" : "items-center"}`}>
          {logo.url ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={logo.url}
              alt={logo.alt || "Logo"}
              className={`h-16 w-16 flex-shrink-0 object-contain ${showText ? "rounded-full" : "rounded-lg"}`}
            />
          ) : (
            <button
              title={`Choose an image for item ${i + 1}`}
              onClick={() => setLibrary(i)}
              aria-label={`Choose image for item ${i + 1}`}
              className={`flex h-16 w-16 flex-shrink-0 items-center justify-center border-2 border-dashed border-[#EFE6E6] bg-[#FBF8F8] text-[#9C8C8C] transition-all duration-500 ${EASE} hover:border-lyp-cherry/30 hover:text-lyp-cherry ${showText ? "rounded-full" : "rounded-lg"}`}
            >
              <Images strokeWidth={1.25} className="h-5 w-5" />
            </button>
          )}
          <div className="min-w-0 flex-1 space-y-1.5">
            <input
              type="text"
              value={logo.alt}
              onChange={(e) => updateField(i, "alt", e.target.value)}
              placeholder="Alt text"
              aria-label={`Alt text for item ${i + 1}`}
              className={ic + " px-3 py-2 text-[12px]"}
            />
            {showText && (
              <textarea
                value={logo.text ?? ""}
                onChange={(e) => updateField(i, "text", e.target.value)}
                rows={2}
                placeholder="Result copy. For example: 40% increase in bookings! The Truffle campaign was sold out within one hour."
                aria-label={`Result copy for item ${i + 1}`}
                className={ic + " px-3 py-2 text-[12px]"}
              />
            )}
            {logo.url && (
              <button
                title={`Choose a different image for item ${i + 1}`}
                onClick={() => setLibrary(i)}
                className={`flex items-center gap-1 font-body text-[11px] font-medium text-[#867474] transition-colors duration-500 ${EASE} hover:text-lyp-cherry`}
              >
                <Images strokeWidth={1.5} className="h-3 w-3" /> Replace
              </button>
            )}
          </div>
          <button
            onClick={() => removeRow(i)}
            className={`flex-shrink-0 rounded-full p-1.5 text-[#867474] transition-all duration-500 ${EASE} hover:bg-lyp-cherry/[0.06] hover:text-lyp-cherry`}
            title="Remove"
            aria-label={`Remove item ${i + 1}`}
          >
            <Trash2 strokeWidth={1.5} className="h-4 w-4" />
          </button>
        </div>
      ))}
      <MediaLibraryModal
        open={library !== null}
        onClose={() => {
          setLibrary(null);
          pendingRef.current = null;
        }}
        onSelect={handlePick}
        multiple={library === "add"}
        title={library === "add" ? "Add Images" : "Replace Image"}
        hint={sizeHint}
      />
      <div className="flex flex-wrap items-center gap-4">
        <button
          title="Add images from the media library"
          onClick={() => {
            pendingRef.current = null;
            setLibrary("add");
          }}
          className={`flex items-center gap-1.5 font-body text-[12.5px] font-semibold text-lyp-cherry transition-opacity duration-500 ${EASE} hover:opacity-70`}
        >
          <Images strokeWidth={1.5} className="h-4 w-4" /> Add images from library
        </button>
        <button onClick={addRow} className={ghostButtonClasses} title={`${addLabel} as an empty row`}>
          <Plus strokeWidth={1.5} className="h-4 w-4" /> {addLabel}
        </button>
      </div>
    </div>
  );
}


/**
 * Collapsed preview of a block's content.
 *
 * Image blocks show thumbnails: a row of storage URLs is unreadable and tells
 * you nothing about what the block actually contains.
 */
function BlockPreview({ block, onAdd }: { block: Block; onAdd?: () => void }) {
  const type = block.type;

  if (isImageListType(type) && Array.isArray(block.content)) {
    const items = (block.content as LogoItem[]).filter((i) => i?.url);

    /* ADD ANOTHER WITHOUT OPENING THE BLOCK.
       Putting one more logo in used to mean pressing Edit, scrolling to the
       bottom of the editor, adding it and pressing Done. The row already
       shows what is in the block, so the place to add to it is here, at the
       end of the row it is being added to. */
    const plus = onAdd ? (
      <button
        type="button"
        onClick={onAdd}
        title={`${addLabelFor(type)} to this block`}
        aria-label={addLabelFor(type)}
        className={`flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-lg border border-dashed border-[#D9C9C9] text-[#867474] transition-all duration-500 ${EASE} hover:border-lyp-cherry/40 hover:text-lyp-cherry`}
      >
        <Plus strokeWidth={1.5} className="h-4 w-4" />
      </button>
    ) : null;

    if (items.length === 0)
      return (
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-body text-[13px] text-[#9C8C8C]">(no images yet)</p>
          {plus}
        </div>
      );

    const shown = items.slice(0, 8);
    return (
      <div className="flex flex-wrap items-center gap-2">
        {shown.map((item, i) => (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            key={`${item.url}-${i}`}
            src={item.url}
            alt={item.alt || ""}
            title={item.alt || item.url.split("/").pop()}
            className="h-12 w-auto max-w-[5rem] flex-shrink-0 rounded-lg object-contain"
          />
        ))}
        {items.length > shown.length && (
          <span className="font-body text-[11px] text-[#867474]">
            +{items.length - shown.length} more
          </span>
        )}
        {plus}
      </div>
    );
  }

  if (type === "image" && typeof block.content === "string" && block.content.trim()) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={block.content}
        alt=""
        className="h-12 w-auto max-w-[5rem] rounded-lg object-contain"
      />
    );
  }

  return (
    <p className="line-clamp-3 whitespace-pre-wrap font-body text-[13px] leading-relaxed text-[#6B5A5A]">
      {contentToString(block.content, block.type) || "(empty)"}
    </p>
  );
}

function BlockRow({ block, idx, total, onEdit, onDelete, onMove, onAddImage, onPlace }: {
  block: Block; idx: number; total: number;
  onEdit: () => void; onDelete: () => void; onMove: (dir: "up" | "down") => void;
  /** Only for image-list blocks; opens the library and appends what is chosen. */
  onAddImage?: () => void;
  /** Only for text blocks on a service page; moves it above or below what's included. */
  onPlace?: (p: Placement) => void;
}) {
  const iconButton =
    `rounded-full p-1.5 text-[#867474] transition-all duration-500 ${EASE} hover:text-lyp-cherry disabled:opacity-30 disabled:hover:text-[#867474]`;

  // Only the handle picks the row up. If the whole row were the drag target,
  // the Edit and Delete buttons on it would stop being clickable.
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id });

  // Translate only. Scaling a row that is being carried makes the rest of the
  // list jump about under the pointer.
  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  const alone = total === 1;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group relative flex items-start gap-3 rounded-2xl border bg-lyp-white p-3.5 transition-all duration-500 ${EASE} hover:border-lyp-cherry/20 hover:shadow-[0_12px_28px_-16px_rgba(61,11,17,0.25)] ${
        isDragging
          ? "z-10 border-lyp-cherry/30 shadow-[0_18px_36px_-18px_rgba(61,11,17,0.35)]"
          : "border-[#EFE6E6]"
      }`}
    >
      {/* The grip used to be decoration, which is why the client kept trying
          to drag it. It is the handle now, and it matches the one on the
          onboarding questions. */}
      <button
        type="button"
        disabled={alone}
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        title="Drag to reorder, or use the up and down arrows on the right"
        aria-label={`Reorder this ${typeLabel(block.type)} block, ${idx + 1} of ${total}`}
        className={`mt-0.5 flex h-7 w-7 flex-shrink-0 touch-none select-none items-center justify-center rounded-lg transition-colors duration-500 ${EASE} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lyp-cherry/40 ${
          alone
            ? "cursor-not-allowed text-[#D4C6C6]"
            : "cursor-grab text-[#9C8C8C] hover:bg-[#F1E8E8] hover:text-[#6B5A5A] active:cursor-grabbing"
        }`}
      >
        <GripVertical strokeWidth={1.5} className="h-4 w-4" />
      </button>
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-center gap-2">
          <span className={`inline-block rounded-full px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.14em] ${typeBadge(block.type)}`}>{typeLabel(block.type)}</span>
          <span className="font-mono text-[11px] tabular-nums text-[#9C8C8C]">#{block.sequence}</span>
        </div>
        <BlockPreview block={block} onAdd={onAddImage} />
        {onPlace && (
          <div className="mt-2.5">
            <PlacementChoice value={asPlacement(block.placement)} onChange={onPlace} />
          </div>
        )}
      </div>
      <div className={`flex items-center gap-0.5 opacity-0 transition-opacity duration-500 ${EASE} group-focus-within:opacity-100 group-hover:opacity-100`}>
        <button onClick={() => onMove("up")} disabled={idx === 0} className={iconButton} title="Move up" aria-label="Move block up"><ArrowUp strokeWidth={1.5} className="h-4 w-4" /></button>
        <button onClick={() => onMove("down")} disabled={idx === total - 1} className={iconButton} title="Move down" aria-label="Move block down"><ArrowDown strokeWidth={1.5} className="h-4 w-4" /></button>
        <button onClick={onEdit} className={iconButton} title="Edit" aria-label="Edit block"><Pencil strokeWidth={1.5} className="h-4 w-4" /></button>
        <button onClick={onDelete} className={iconButton} title="Delete" aria-label="Delete block"><Trash2 strokeWidth={1.5} className="h-4 w-4" /></button>
      </div>
    </div>
  );
}



export function ContentBlocksEditor({ pageId, initialBlocks, onDraftChange, isServicePage = false, platformLogos = [] }: ContentBlocksEditorProps) {
  const [blocks, setBlocks] = useState<Block[]>(initialBlocks);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editType, setEditType] = useState<BlockType>("paragraph");
  const [editContent, setEditContent] = useState("");
  const [editLogos, setEditLogos] = useState<LogoItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [addingNew, setAddingNew] = useState(false);
  const [newType, setNewType] = useState<BlockType>("paragraph");
  const [newContent, setNewContent] = useState("");
  const [newLogos, setNewLogos] = useState<LogoItem[]>([]);
  const [editPlacement, setEditPlacement] = useState<Placement>("below");
  const [newPlacement, setNewPlacement] = useState<Placement>("below");

  /** Placement is only saved where it means something: text on a service slide. */
  const placementFor = (type: string | null, p: Placement): Placement | undefined =>
    isServicePage && isTextColumnType(type) ? p : undefined;

  const getEditContent = (type: BlockType) =>
    isImageListType(type) ? editLogos : stringToContent(type, editContent);

  const getNewContent = (type: BlockType) =>
    isImageListType(type) ? newLogos : stringToContent(type, newContent);

  // What the page looks like right now, saved or not.
  const draftBlocks = useMemo(() => {
    let draft = blocks;

    if (editingId) {
      draft = draft.map((b) =>
        b.id === editingId
          ? { ...b, type: editType, content: getEditContent(editType), placement: placementFor(editType, editPlacement) ?? b.placement }
          : b,
      );
    }

    if (addingNew) {
      const maxSequence = draft.reduce(
        (max, b) => Math.max(max, b.sequence ?? 0),
        -1,
      );
      draft = [
        ...draft,
        {
          id: "draft-new-block",
          type: newType,
          content: getNewContent(newType),
          sequence: maxSequence + 1,
          placement: placementFor(newType, newPlacement) ?? null,
        },
      ];
    }

    return draft;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    blocks,
    editingId,
    editType,
    editContent,
    editLogos,
    editPlacement,
    addingNew,
    newType,
    newContent,
    newLogos,
    newPlacement,
  ]);

  useEffect(() => {
    onDraftChange?.(draftBlocks);
  }, [draftBlocks, onDraftChange]);

  const startEdit = (block: Block) => {
    setEditingId(block.id);
    const t = (block.type ?? "paragraph") as BlockType;
    setEditType(t);
    setEditPlacement(asPlacement(block.placement));
    if (isImageListType(t) && Array.isArray(block.content)) {
      setEditLogos(block.content as LogoItem[]);
    } else {
      setEditLogos([]);
      setEditContent(contentToString(block.content, block.type));
    }
  };

  // The open block writes itself as you type; Done just closes the editor.
  const { status: blockStatus, markSaved: markBlockSaved } = useAutosave(
    editingId
      ? { id: editingId, type: editType, content: getEditContent(editType), placement: placementFor(editType, editPlacement) }
      : null,
    async (value) => {
      if (!value) return { error: null };
      const existing = blocks.find((b) => b.id === value.id);
      const res = await upsertContentBlock({
        id: value.id,
        page_id: pageId,
        type: value.type,
        content: value.content,
        sequence: existing?.sequence ?? 0,
        placement: value.placement,
      });
      if (res.data) {
        setBlocks((prev) =>
          prev.map((b) => (b.id === value.id ? { ...b, ...res.data } : b)),
        );
      }
      return { error: res.error };
    },
    { enabled: !!editingId },
  );

  const handleSave = async (blockId: string) => {
    setSaving(true);
    const existing = blocks.find((b) => b.id === blockId);
    const res = await upsertContentBlock({
      id: blockId, page_id: pageId, type: editType,
      content: getEditContent(editType),
      sequence: existing?.sequence ?? 0,
      placement: placementFor(editType, editPlacement),
    });
    setSaving(false);
    if (res.error) { toast.error(res.error); return; }
    if (res.data) {
      setBlocks((prev) => prev.map((b) => (b.id === blockId ? { ...b, ...res.data } : b)));
      setEditingId(null);
      // Saved just now, so closing the editor has nothing left pending.
      markBlockSaved(null, { silent: true });
    }
  };

  const handleAdd = async () => {
    setSaving(true);
    const nextSeq = blocks.length > 0 ? Math.max(...blocks.map((b) => b.sequence ?? 0)) + 1 : 0;
    const res = await upsertContentBlock({
      page_id: pageId, type: newType,
      content: getNewContent(newType), sequence: nextSeq,
      placement: placementFor(newType, newPlacement),
    });
    setSaving(false);
    if (res.error) { toast.error(res.error); return; }
    if (res.data) {
      toast.success("Block added");
      setBlocks((prev) => [...prev, res.data as Block]);
      setNewContent(""); setNewLogos([]); setNewPlacement("below"); setAddingNew(false);
    }
  };

  /**
   * MOVE A TEXT BLOCK ABOVE OR BELOW WHAT'S INCLUDED, FROM ITS OWN ROW.
   * Saved there and then, and shown in the preview straight away.
   */
  const handlePlace = async (blockId: string, placement: Placement) => {
    const block = blocks.find((b) => b.id === blockId);
    if (!block) return;
    const before = block.placement ?? null;
    setBlocks((prev) => prev.map((b) => (b.id === blockId ? { ...b, placement } : b)));
    const res = await upsertContentBlock({
      id: block.id,
      page_id: pageId,
      type: block.type ?? "paragraph",
      content: block.content,
      sequence: block.sequence ?? 0,
      placement,
    });
    if (res.error) {
      setBlocks((prev) => prev.map((b) => (b.id === blockId ? { ...b, placement: before } : b)));
      toast.error(res.error);
    }
  };

  /* PLATFORM LOGOS. They live in the page's Logos block, the same block Meta
     Digital Ads uses, so the Logos row above and these buttons always agree. */
  const logosBlock = blocks.find((b) => b.type === "logos") ?? null;
  const currentLogos: LogoItem[] =
    logosBlock && Array.isArray(logosBlock.content) ? (logosBlock.content as LogoItem[]) : [];
  const logosBlockOpen = !!logosBlock && editingId === logosBlock.id;
  const [logoSaving, setLogoSaving] = useState(false);
  const logoIsOn = (logo: PlatformLogo) => currentLogos.some((l) => sameLogo(l, logo));

  const toggleLogo = async (logo: PlatformLogo) => {
    if (logosBlockOpen || logoSaving) return;
    const name = logo.alt || "Logo";
    setLogoSaving(true);
    try {
      if (logoIsOn(logo)) {
        if (!logosBlock) return;
        const next = currentLogos.filter((l) => !sameLogo(l, logo));
        if (next.length === 0) {
          // Nothing left in it, so the empty block goes rather than sitting
          // in the list saying "(no images yet)".
          const res = await deleteContentBlock(logosBlock.id, pageId);
          if (res.error) { toast.error(res.error); return; }
          setBlocks((prev) => prev.filter((b) => b.id !== logosBlock.id));
        } else {
          const res = await upsertContentBlock({
            id: logosBlock.id, page_id: pageId, type: "logos",
            content: next, sequence: logosBlock.sequence ?? 0,
          });
          if (res.error) { toast.error(res.error); return; }
          setBlocks((prev) => prev.map((b) => (b.id === logosBlock.id ? { ...b, content: next } : b)));
        }
        toast.success(`${name} logo taken off`);
        return;
      }

      const item = { url: logo.url, alt: logo.alt };
      if (logosBlock) {
        const next = [...currentLogos, item];
        const res = await upsertContentBlock({
          id: logosBlock.id, page_id: pageId, type: "logos",
          content: next, sequence: logosBlock.sequence ?? 0,
        });
        if (res.error) { toast.error(res.error); return; }
        setBlocks((prev) => prev.map((b) => (b.id === logosBlock.id ? { ...b, content: next } : b)));
      } else {
        const nextSeq = blocks.length > 0 ? Math.max(...blocks.map((b) => b.sequence ?? 0)) + 1 : 0;
        const res = await upsertContentBlock({
          page_id: pageId, type: "logos", content: [item], sequence: nextSeq,
        });
        if (res.error) { toast.error(res.error); return; }
        if (res.data) setBlocks((prev) => [...prev, res.data as Block]);
      }
      toast.success(`${name} logo added`);
    } finally {
      setLogoSaving(false);
    }
  };

  /**
   * APPEND TO AN IMAGE BLOCK FROM ITS OWN ROW.
   *
   * The plus on a collapsed logos row opens the library; whatever is chosen is
   * added to the end of that block and saved there and then. The block is
   * never opened, so there is nothing left half-edited if they wander off.
   */
  const [addingToBlockId, setAddingToBlockId] = useState<string | null>(null);
  const addingToBlock = blocks.find((b) => b.id === addingToBlockId) ?? null;

  const handleAppendImages = async (blockId: string, urls: string[]) => {
    const block = blocks.find((b) => b.id === blockId);
    if (!block || urls.length === 0) return;

    const current = Array.isArray(block.content)
      ? (block.content as LogoItem[])
      : [];
    const next = [...current, ...urls.map((url) => ({ url, alt: "" }))];

    setSaving(true);
    const res = await upsertContentBlock({
      id: block.id,
      page_id: pageId,
      type: (block.type ?? "logos") as BlockType,
      content: next,
      sequence: block.sequence ?? 0,
    });
    setSaving(false);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    if (res.data) {
      setBlocks((prev) =>
        prev.map((b) => (b.id === blockId ? { ...b, ...res.data } : b)),
      );
      toast.success(urls.length === 1 ? "Image added" : `${urls.length} images added`);
    }
  };

  const handleDelete = async (blockId: string) => {
    if (!confirm("Delete this content block?")) return;
    const res = await deleteContentBlock(blockId, pageId);
    if (res.error) toast.error(res.error);
    else { toast.success("Block deleted"); setBlocks((prev) => prev.filter((b) => b.id !== blockId)); }
  };

  /**
   * TAKE A NEW ORDER AND WRITE DOWN WHAT MOVED.
   *
   * A drag can carry one block past many others, so a swap of two rows is not
   * enough: every row between where it left and where it landed shifts by one.
   * The whole list is renumbered from the new order, then only the blocks whose
   * sequence actually changed are saved. That keeps a drag across a long page
   * from writing a row that has not moved.
   */
  const applyOrder = async (ordered: Block[]) => {
    const reseq = ordered.map((b, i) => ({ ...b, sequence: i }));
    const before = new Map(blocks.map((b) => [b.id, b.sequence]));
    const moved = reseq.filter((b) => before.get(b.id) !== b.sequence);

    setBlocks(reseq);
    if (moved.length === 0) return;

    const results = await Promise.all(
      moved.map((b) =>
        upsertContentBlock({
          id: b.id,
          page_id: pageId,
          type: b.type ?? "paragraph",
          content: b.content,
          sequence: b.sequence ?? 0,
        }),
      ),
    );
    if (results.some((r) => r.error)) {
      toast.error("The new order did not save. Reload the page to see what stuck.");
    }
  };

  const handleMove = async (blockId: string, dir: "up" | "down") => {
    const idx = blocks.findIndex((b) => b.id === blockId);
    const swap = dir === "up" ? idx - 1 : idx + 1;
    if (swap < 0 || swap >= blocks.length) return;
    const updated = [...blocks];
    [updated[idx], updated[swap]] = [updated[swap], updated[idx]];
    await applyOrder(updated);
  };

  // A pointer has to travel a few pixels before a drag starts, so a plain
  // click on the handle is still a click and does not shuffle the page.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = blocks.findIndex((b) => b.id === active.id);
    const to = blocks.findIndex((b) => b.id === over.id);
    if (from === -1 || to === -1) return;
    await applyOrder(arrayMove(blocks, from, to));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-lyp-cherry/[0.06] ring-1 ring-lyp-cherry/10">
            <Layers strokeWidth={1.25} className="h-4 w-4 text-lyp-cherry" />
          </span>
          <h2 className="font-heading text-[16px] font-bold tracking-[-0.02em] text-lyp-black">
            Content Blocks
          </h2>
          <SaveStatusBadge status={blockStatus} />
        </div>
        <button onClick={() => setAddingNew(true)} disabled={addingNew}
          title="Add a content block to this page"
          className={`group inline-flex items-center gap-3 rounded-full bg-lyp-cherry py-1.5 pl-6 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] transition-all duration-500 ${EASE} hover:bg-[#c22e2e] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none`}>
          Add Block
          <span className={`flex h-8 w-8 items-center justify-center rounded-full bg-lyp-white/15 transition-transform duration-500 ${EASE} group-hover:scale-105`}>
            <Plus strokeWidth={1.5} className="h-4 w-4" />
          </span>
        </button>
      </div>

      {/* With no text block yet there is nothing to show the Above or Below
          choice on, so say where it comes from. */}
      {isServicePage && (
        <p className="-mt-2 font-body text-[11.5px] leading-relaxed text-[#9C8C8C]">
          Add a Paragraph block, then choose Above or Below what&rsquo;s included.
        </p>
      )}

      {blocks.length === 0 && !addingNew && (
        <div className="px-8 py-10 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-lyp-cherry/[0.05] ring-1 ring-lyp-cherry/10">
            <Layers strokeWidth={1} className="h-6 w-6 text-lyp-cherry/60" />
          </span>
          <p className="mt-5 font-body text-[14px] text-[#6B5A5A]">
            No content blocks yet.
          </p>
          <button
            title="Add the first content block to this page"
            onClick={() => setAddingNew(true)}
            className={`mt-4 inline-flex items-center gap-2 font-body text-[13px] font-semibold text-lyp-cherry transition-opacity duration-500 ${EASE} hover:opacity-70`}
          >
            <Plus strokeWidth={1.5} className="h-3.5 w-3.5" />
            Add your first block
          </button>
        </div>
      )}

      {/* The rows sort within this list and nowhere else. A block that is open
          for editing renders its editor instead of a row, so it is not a drop
          target while it is open. */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={blocks.map((b) => b.id)}
          strategy={verticalListSortingStrategy}
        >
          <div className="space-y-2.5">
            {blocks.map((block, idx) =>
              editingId === block.id ? (
                <div key={block.id} className="space-y-3.5 rounded-2xl border border-lyp-cherry/25 bg-[#FBF8F8] p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <TypeSelect value={editType} onChange={setEditType} />
                    <span className="font-mono text-[11px] tabular-nums text-[#867474]">seq: {block.sequence}</span>
                  </div>
                  {isImageListType(editType)
                    ? <LogosEditor logos={editLogos} onChange={setEditLogos} addLabel={addLabelFor(editType)} label={imageListLabel(editType)} showText={withCopy(editType)} sizeHint={sizeHintFor(editType)} />
                    : editType === "image"
                    ? <ImageUploadEditor value={editContent} onChange={setEditContent} sizeHint={sizeHintFor(editType)} />
                    : <BlockTextarea type={editType} value={editContent} onChange={setEditContent} />
                  }
                  {placementFor(editType, editPlacement) && (
                    <PlacementChoice value={editPlacement} onChange={setEditPlacement} />
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    <button onClick={() => handleSave(block.id)} disabled={saving}
                      title="Close this block. Changes save as you type"
                      className={`group inline-flex items-center gap-3 rounded-full bg-lyp-cherry py-1.5 pl-6 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] transition-all duration-500 ${EASE} hover:bg-[#c22e2e] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none`}>
                      Done
                      <span className={`flex h-8 w-8 items-center justify-center rounded-full bg-lyp-white/15 transition-transform duration-500 ${EASE} group-hover:scale-105`}>
                        {saving ? <Loader2 strokeWidth={1.5} className="h-4 w-4 animate-spin" /> : <Check strokeWidth={1.5} className="h-4 w-4" />}
                      </span>
                    </button>
                    <SaveStatusBadge status={blockStatus} />
                  </div>
                </div>
              ) : (
                <BlockRow key={block.id} block={block} idx={idx} total={blocks.length}
                  onEdit={() => startEdit(block)} onDelete={() => handleDelete(block.id)}
                  onMove={(dir) => handleMove(block.id, dir)}
                  onAddImage={
                    isImageListType(block.type)
                      ? () => setAddingToBlockId(block.id)
                      : undefined
                  }
                  onPlace={
                    isServicePage && isTextColumnType(block.type)
                      ? (p) => void handlePlace(block.id, p)
                      : undefined
                  } />
              )
            )}
          </div>
        </SortableContext>
      </DndContext>

      {addingNew && (
        <div className="space-y-3.5 rounded-2xl border border-dashed border-lyp-cherry/30 bg-lyp-cherry/[0.04] p-4">
          <div className="flex flex-wrap items-center gap-3">
            <TypeSelect value={newType} onChange={setNewType} />
            <span className="font-body text-[10px] font-medium uppercase tracking-[0.22em] text-lyp-cherry/70">New block</span>
          </div>
          {isImageListType(newType)
            ? <LogosEditor logos={newLogos} onChange={setNewLogos} addLabel={addLabelFor(newType)} label={imageListLabel(newType)} showText={withCopy(newType)} sizeHint={sizeHintFor(newType)} />
            : newType === "image"
            ? <ImageUploadEditor value={newContent} onChange={setNewContent} sizeHint={sizeHintFor(newType)} />
            : <BlockTextarea type={newType} value={newContent} onChange={setNewContent} />
          }
          {placementFor(newType, newPlacement) && (
            <PlacementChoice value={newPlacement} onChange={setNewPlacement} />
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            <button onClick={handleAdd} disabled={saving}
              title="Save this new block to the page"
              className={`group inline-flex items-center gap-3 rounded-full bg-lyp-cherry py-1.5 pl-6 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-white shadow-[0_10px_30px_-10px_rgba(178,38,38,0.5)] transition-all duration-500 ${EASE} hover:bg-[#c22e2e] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none`}>
              Add
              <span className={`flex h-8 w-8 items-center justify-center rounded-full bg-lyp-white/15 transition-transform duration-500 ${EASE} group-hover:scale-105`}>
                {saving ? <Loader2 strokeWidth={1.5} className="h-4 w-4 animate-spin" /> : <Plus strokeWidth={1.5} className="h-4 w-4" />}
              </span>
            </button>
            <button onClick={() => { setAddingNew(false); setNewContent(""); setNewLogos([]); setNewPlacement("below"); }}
              title="Discard this new block"
              className={`group inline-flex items-center gap-3 rounded-full border border-[#EFE6E6] bg-lyp-white py-1.5 pl-6 pr-1.5 font-body text-[13px] font-semibold tracking-wide text-lyp-black transition-all duration-500 ${EASE} hover:border-lyp-cherry/25 hover:text-lyp-cherry active:scale-[0.985]`}>
              Cancel
              <span className={`flex h-8 w-8 items-center justify-center rounded-full bg-[#F7F1F1] transition-transform duration-500 ${EASE} group-hover:scale-105`}>
                <X strokeWidth={1.5} className="h-4 w-4" />
              </span>
            </button>
          </div>
        </div>
      )}

      {isServicePage && platformLogos.length > 0 && (
        <PlatformLogosPicker
          logos={platformLogos}
          isOn={logoIsOn}
          onToggle={(logo) => void toggleLogo(logo)}
          disabled={logosBlockOpen || logoSaving}
          note={logosBlockOpen ? "Press Done on the open Logos block first." : undefined}
        />
      )}

      {/* The library behind the plus on a collapsed image row. Several can be
          picked in one visit, and each one lands at the end of that block. */}
      <MediaLibraryModal
        open={addingToBlockId !== null}
        onClose={() => setAddingToBlockId(null)}
        multiple
        onSelect={(url) => {
          if (addingToBlockId) void handleAppendImages(addingToBlockId, [url]);
        }}
        title={addingToBlock ? typeLabel(addingToBlock.type) : "Images"}
        hint={
          addingToBlock?.type
            ? IMAGE_SIZE_HINTS[addingToBlock.type] ?? undefined
            : undefined
        }
      />
    </div>
  );
}
