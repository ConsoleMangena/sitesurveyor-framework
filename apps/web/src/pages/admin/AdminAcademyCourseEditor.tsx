import { useMemo, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Eye,
  GripVertical,
  Image as ImageIcon,
  List,
  Loader2,
  MessageSquare,
  Plus,
  Save,
  Trash2,
  Type,
  Video,
} from "lucide-react";

import ErrorNotice from "@/components/errors/ErrorNotice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CourseBlocks, CourseHeroVideo, CourseResources, CourseSubmodules } from "@/components/academy/CourseContent.tsx";
import { ACADEMY_TRACKS, type CourseBlock, type CourseSubmodule, type QuizQuestion } from "../../lib/academy/curriculum.ts";
import { trackOptionsFor } from "../../lib/academy/tracks.ts";
import type {
  AcademyCourseInput,
  AcademyCourseRow,
} from "../../lib/repositories/academyCourses";

/* ── Draft model ─────────────────────────────────────────────────────────── */

type BlockType = CourseBlock["type"];
type CalloutTone = "info" | "warning" | "success";

interface DraftBlock {
  type: BlockType;
  text: string;
  itemsText: string;
  url: string;
  title: string;
  caption: string;
  tone: CalloutTone;
}

interface DraftQuestion {
  question: string;
  options: string[];
  answer: number;
  explain: string;
}

interface DraftResource {
  label: string;
  url: string;
}

/** One editable submodule: title, summary, content blocks and its own quiz. */
interface DraftSubmodule {
  title: string;
  summary: string;
  blocks: DraftBlock[];
  quiz: DraftQuestion[];
}

interface DraftCourse {
  id: string;
  title: string;
  track: string;
  level: string;
  minutes: string;
  summary: string;
  stepsText: string;
  tagsText: string;
  videoUrl: string;
  videoTitle: string;
  published: boolean;
  sort: string;
  /** Id of the prerequisite course, "" for none (learning-path lock). */
  prerequisiteId: string;
  quiz: DraftQuestion[];
  blocks: DraftBlock[];
  resources: DraftResource[];
  submodules: DraftSubmodule[];
}

const SLUG = /^[a-z0-9-]+$/;
const LEVELS = [
  { value: "beginner", label: "Beginner" },
  { value: "intermediate", label: "Intermediate" },
  { value: "advanced", label: "Advanced" },
];

const BLOCK_TYPES: { value: BlockType; label: string; icon: ReactNode }[] = [
  { value: "paragraph", label: "Paragraph", icon: <Type className="size-3.5" /> },
  { value: "heading", label: "Heading", icon: <Type className="size-3.5 font-bold" /> },
  { value: "list", label: "List", icon: <List className="size-3.5" /> },
  { value: "video", label: "Video", icon: <Video className="size-3.5" /> },
  { value: "image", label: "Image", icon: <ImageIcon className="size-3.5" /> },
  { value: "callout", label: "Callout", icon: <MessageSquare className="size-3.5" /> },
];

function emptyBlock(type: BlockType): DraftBlock {
  return { type, text: "", itemsText: "", url: "", title: "", caption: "", tone: "info" };
}

function emptySubmodule(): DraftSubmodule {
  return { title: "", summary: "", blocks: [], quiz: [] };
}

function toDraftSubmodule(submodule: CourseSubmodule): DraftSubmodule {
  return {
    title: submodule.title,
    summary: submodule.summary ?? "",
    blocks: submodule.blocks.map(toDraftBlock),
    quiz: (submodule.quiz ?? []).map((q) => ({
      question: q.question,
      options: [...q.options],
      answer: q.answer,
      explain: q.explain,
    })),
  };
}

/** Slug for a submodule id, unique within the course. */
function submoduleId(title: string, index: number, taken: Set<string>): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || `sm-${index + 1}`;
  let id = `${base}-${index + 1}`;
  let n = index + 1;
  while (taken.has(id)) {
    n += 1;
    id = `${base}-${n}`;
  }
  taken.add(id);
  return id;
}

function toDraftBlock(block: CourseBlock): DraftBlock {
  switch (block.type) {
    case "list":
      return { ...emptyBlock("list"), itemsText: block.items.join("\n") };
    case "video":
      return { ...emptyBlock("video"), url: block.url, title: block.title ?? "" };
    case "image":
      return { ...emptyBlock("image"), url: block.url, caption: block.caption ?? "" };
    case "callout":
      return { ...emptyBlock("callout"), tone: block.tone, text: block.text };
    case "heading":
      return { ...emptyBlock("heading"), text: block.text };
    default:
      return { ...emptyBlock("paragraph"), text: block.text };
  }
}

function fromDraftBlock(draft: DraftBlock): CourseBlock {
  switch (draft.type) {
    case "list":
      return { type: "list", items: draft.itemsText.split("\n").map((l) => l.trim()).filter(Boolean) };
    case "video":
      return { type: "video", url: draft.url.trim(), title: draft.title.trim() || undefined };
    case "image":
      return { type: "image", url: draft.url.trim(), caption: draft.caption.trim() || undefined };
    case "callout":
      return { type: "callout", tone: draft.tone, text: draft.text.trim() };
    case "heading":
      return { type: "heading", text: draft.text.trim() };
    default:
      return { type: "paragraph", text: draft.text.trim() };
  }
}

function toDraft(row?: AcademyCourseRow): DraftCourse {
  return {
    id: row?.id ?? "",
    title: row?.title ?? "",
    track: row?.track ?? ACADEMY_TRACKS[0].id,
    level: row?.level ?? "beginner",
    minutes: row ? String(row.minutes) : "5",
    summary: row?.summary ?? "",
    stepsText: row ? row.steps.join("\n") : "",
    tagsText: row ? row.tags.join(", ") : "",
    videoUrl: row?.videoUrl ?? "",
    videoTitle: row?.videoTitle ?? "",
    published: row?.published ?? false,
    sort: row ? String(row.sort) : "0",
    prerequisiteId: row?.prerequisiteId ?? "",
    quiz: row
      ? row.quiz.map((q) => ({ question: q.question, options: [...q.options], answer: q.answer, explain: q.explain }))
      : [],
    blocks: row ? row.blocks.map(toDraftBlock) : [],
    resources: row
      ? row.resources.map((r) => ({
          label: r.label,
          url: r.url,
          imageUrl: r.imageUrl ?? "",
          description: r.description ?? "",
        }))
      : [],
    submodules: row ? (row.submodules ?? []).map(toDraftSubmodule) : [],
  };
}

/** Resource targets may be external https links or site-absolute paths (e.g. /paper/…). */
function isResourceUrl(value: string): boolean {
  return isHttpUrl(value) || value.startsWith("/");
}

/** Resource targets may be external https links or site-absolute paths (e.g. /paper/…). */
function isResourceUrl(value: string): boolean {
  return isHttpUrl(value) || value.startsWith("/");
}

function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(value.trim())) return false;
  try {
    new URL(value.trim());
    return true;
  } catch {
    return false;
  }
}

/** Validates the whole editor and returns the repository-ready course row. */
function validateDraft(draft: DraftCourse, isNew: boolean): AcademyCourseInput {
  const id = draft.id.trim();
  if (isNew && !SLUG.test(id)) {
    throw new Error("Course id must be a lowercase slug (letters, numbers, dashes), e.g. \"earth-observation\".");
  }
  const title = draft.title.trim();
  if (!title) throw new Error("Enter a course title.");
  const track = draft.track.trim() || "general";
  if (!LEVELS.some((level) => level.value === draft.level)) {
    throw new Error("Choose a level (beginner, intermediate or advanced).");
  }
  const minutes = Number(draft.minutes);
  if (!Number.isInteger(minutes) || minutes <= 0) {
    throw new Error("Minutes must be a whole number greater than zero.");
  }
  const sort = Number(draft.sort);
  if (!Number.isFinite(sort)) throw new Error("Display order must be a number.");
  const prerequisiteId = draft.prerequisiteId.trim();
  if (prerequisiteId === id) throw new Error("A course cannot be its own prerequisite.");
  const steps = draft.stepsText.split("\n").map((line) => line.trim()).filter(Boolean);
  const tags = draft.tagsText
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 8);

  const videoUrl = draft.videoUrl.trim();
  if (videoUrl && !isHttpUrl(videoUrl)) {
    throw new Error("The hero video must be a valid http(s) URL — paste the YouTube link, e.g. https://www.youtube.com/watch?v=…");
  }

  const blocks = draft.blocks.map(fromDraftBlock);
  validateBlocks(blocks, (index) => `Content block ${index + 1}`);

  const submodules: CourseSubmodule[] = [];
  const takenSubmoduleIds = new Set<string>();
  for (const [smIndex, draftSubmodule] of draft.submodules.entries()) {
    const smLabel = `Submodule ${smIndex + 1}`;
    const title = draftSubmodule.title.trim();
    if (!title) throw new Error(`${smLabel}: enter a title.`);
    const smBlocks = draftSubmodule.blocks.map(fromDraftBlock);
    validateBlocks(smBlocks, (index) => `${smLabel} block ${index + 1}`);
    const smQuiz = validateQuiz(draftSubmodule.quiz, (qIndex) => `${smLabel} question ${qIndex + 1}`);
    if (smBlocks.length === 0 && smQuiz.length === 0) {
      throw new Error(`${smLabel}: add content blocks (text) or at least one quiz question.`);
    }
    submodules.push({
      id: submoduleId(title, smIndex, takenSubmoduleIds),
      title,
      summary: draftSubmodule.summary.trim() || undefined,
      blocks: smBlocks,
      quiz: smQuiz,
    });
  }

  const resources = draft.resources
    .map((r) => ({
      label: r.label.trim(),
      url: r.url.trim(),
      imageUrl: r.imageUrl.trim() || null,
      description: r.description.trim() || null,
    }))
    .filter((r) => r.label || r.url);
  for (const [index, resource] of resources.entries()) {
    if (!resource.label) throw new Error(`Resource ${index + 1}: enter a label.`);
    if (!isResourceUrl(resource.url))
      throw new Error(`Resource ${index + 1}: enter a valid https URL or a site path like /paper/….`);
  }

  // The course-level quiz is the final assessment; when the course is split
  // into submodules, each submodule carries its own questions instead and the
  // course quiz is optional.
  if (draft.quiz.length === 0 && draft.submodules.length === 0) {
    throw new Error("Add at least one quiz question (or a submodule with questions).");
  }
  const quiz: QuizQuestion[] = validateQuiz(draft.quiz, (index) => `Question ${index + 1}`);

  return {
    id,
    title,
    track,
    minutes,
    summary: draft.summary.trim(),
    steps,
    quiz,
    published: draft.published,
    sort,
    level: draft.level,
    tags,
    videoUrl: videoUrl || null,
    videoTitle: draft.videoTitle.trim(),
    blocks,
    resources,
    submodules,
    prerequisiteId: prerequisiteId || null,
  };
}

/** Validates content blocks; `labelFor` names each block in error messages. */
function validateBlocks(blocks: CourseBlock[], labelFor: (index: number) => string): void {
  for (const [index, block] of blocks.entries()) {
    const label = labelFor(index);
    if (block.type === "paragraph" || block.type === "heading" || block.type === "callout") {
      if (!block.text.trim()) throw new Error(`${label}: enter the text.`);
    }
    if (block.type === "list" && block.items.length === 0) {
      throw new Error(`${label}: add at least one list item (one per line).`);
    }
    if (block.type === "video" || block.type === "image") {
      if (!isHttpUrl(block.url)) throw new Error(`${label}: enter a valid https URL.`);
    }
  }
}

/** Validates draft quiz questions; `labelFor` names each question in errors. */
function validateQuiz(drafts: DraftQuestion[], labelFor: (index: number) => string): QuizQuestion[] {
  return drafts.map((q, index) => {
    const label = labelFor(index);
    const question = q.question.trim();
    if (!question) throw new Error(`${label}: enter the question text.`);
    if (q.options.length !== 4 || q.options.some((option) => !option.trim())) {
      throw new Error(`${label}: all four options are required.`);
    }
    if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) {
      throw new Error(`${label}: choose the correct option.`);
    }
    const explain = q.explain.trim();
    if (!explain) throw new Error(`${label}: add an explanation shown after submitting.`);
    return {
      question,
      options: q.options.map((option) => option.trim()) as [string, string, string, string],
      answer: q.answer,
      explain,
    };
  });
}

/** Drops empty draft blocks so a preview mirrors what learners will see. */
function previewBlocksOf(draftBlocks: DraftBlock[]): CourseBlock[] {
  const blocks: CourseBlock[] = [];
  for (const draftBlock of draftBlocks) {
    const block = fromDraftBlock(draftBlock);
    if (block.type === "list" && block.items.length === 0) continue;
    if ((block.type === "paragraph" || block.type === "heading" || block.type === "callout") && !block.text.trim()) continue;
    if ((block.type === "video" || block.type === "image") && !block.url.trim()) continue;
    blocks.push(block);
  }
  return blocks;
}

/* ── Small building blocks ───────────────────────────────────────────────── */

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function SectionCard({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="space-y-1">
          <CardTitle className="text-base">{title}</CardTitle>
          {description ? (
            <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action}
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}

/* ── Reusable block editor (course body and submodule bodies share it) ───── */

function BlockFieldset({
  block,
  index,
  total,
  idPrefix,
  label,
  onPatch,
  onMove,
  onRemove,
}: {
  block: DraftBlock;
  index: number;
  total: number;
  idPrefix: string;
  label: string;
  onPatch: (patch: Partial<DraftBlock>) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <fieldset className="space-y-3 rounded-lg border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <GripVertical className="size-3.5" aria-hidden="true" /> {label}
        </legend>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            aria-label={`Move ${label.toLowerCase()} up`}
            disabled={index === 0}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            aria-label={`Move ${label.toLowerCase()} down`}
            disabled={index === total - 1}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-xs text-destructive"
            onClick={onRemove}
          >
            <Trash2 className="size-3.5" aria-hidden="true" /> Remove
          </Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${idPrefix}-type`} label="Block type">
          <Select
            value={block.type}
            onValueChange={(value) => onPatch({ type: value as BlockType })}
          >
            <SelectTrigger id={`${idPrefix}-type`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BLOCK_TYPES.map((blockType) => (
                <SelectItem key={blockType.value} value={blockType.value}>
                  {blockType.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {block.type === "callout" ? (
          <Field id={`${idPrefix}-tone`} label="Tone">
            <Select
              value={block.tone}
              onValueChange={(value) => onPatch({ tone: value as CalloutTone })}
            >
              <SelectTrigger id={`${idPrefix}-tone`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="info">Info</SelectItem>
                <SelectItem value="warning">Warning</SelectItem>
                <SelectItem value="success">Success</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        ) : null}
      </div>
      {(block.type === "paragraph" || block.type === "callout") ? (
        <Textarea
          rows={block.type === "paragraph" ? 3 : 2}
          value={block.text}
          placeholder={block.type === "callout" ? "Callout text…" : "Paragraph text…"}
          aria-label={`${label} text`}
          onChange={(event) => onPatch({ text: event.target.value })}
        />
      ) : null}
      {block.type === "heading" ? (
        <Input
          value={block.text}
          placeholder="Section heading…"
          aria-label={`${label} heading`}
          onChange={(event) => onPatch({ text: event.target.value })}
        />
      ) : null}
      {block.type === "list" ? (
        <Textarea
          rows={4}
          value={block.itemsText}
          placeholder="One item per line…"
          aria-label={`${label} list items`}
          onChange={(event) => onPatch({ itemsText: event.target.value })}
        />
      ) : null}
      {block.type === "video" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            value={block.url}
            placeholder="https://www.youtube.com/watch?v=…"
            aria-label={`${label} video URL`}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onPatch({ url: event.target.value })}
          />
          <Input
            value={block.title}
            placeholder="Title (optional)"
            aria-label={`${label} video title`}
            onChange={(event) => onPatch({ title: event.target.value })}
          />
        </div>
      ) : null}
      {block.type === "image" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            value={block.url}
            placeholder="https://…/diagram.png"
            aria-label={`${label} image URL`}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onPatch({ url: event.target.value })}
          />
          <Input
            value={block.caption}
            placeholder="Caption (optional)"
            aria-label={`${label} image caption`}
            onChange={(event) => onPatch({ caption: event.target.value })}
          />
        </div>
      ) : null}
    </fieldset>
  );
}

/* ── Reusable question editor (course quiz and submodule quizzes share it) ─ */

function QuestionFieldset({
  question,
  qIndex,
  onPatchQuestion,
  onPatchOption,
  onRemove,
}: {
  question: DraftQuestion;
  qIndex: number;
  onPatchQuestion: (field: keyof DraftQuestion, value: string | number) => void;
  onPatchOption: (oIndex: number, value: string) => void;
  onRemove: () => void;
}) {
  const label = `Question ${qIndex + 1}`;
  return (
    <fieldset className="space-y-3 rounded-lg border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </legend>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs text-destructive"
          onClick={onRemove}
        >
          <Trash2 className="size-3.5" aria-hidden="true" /> Remove
        </Button>
      </div>
      <Input
        value={question.question}
        placeholder="Question text"
        aria-label={`${label} text`}
        onChange={(event) => onPatchQuestion("question", event.target.value)}
      />
      <div className="grid gap-2 sm:grid-cols-2">
        {question.options.map((option, oIndex) => (
          <Input
            key={oIndex}
            value={option}
            placeholder={`Option ${"ABCD"[oIndex]}`}
            aria-label={`${label} option ${"ABCD"[oIndex]}`}
            onChange={(event) => onPatchOption(oIndex, event.target.value)}
          />
        ))}
      </div>
      <Field id={`q-${qIndex}-answer`} label="Correct option">
        <Select
          value={String(question.answer)}
          onValueChange={(value) => onPatchQuestion("answer", Number(value))}
        >
          <SelectTrigger id={`q-${qIndex}-answer`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {question.options.map((_, oIndex) => (
              <SelectItem key={oIndex} value={String(oIndex)}>
                {"ABCD"[oIndex]}
                {question.options[oIndex].trim() ? ` — ${question.options[oIndex].trim()}` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Textarea
        rows={2}
        value={question.explain}
        placeholder="Explanation shown after submitting, right or wrong"
        aria-label={`${label} explanation`}
        onChange={(event) => onPatchQuestion("explain", event.target.value)}
      />
    </fieldset>
  );
}

/* ── Editor ──────────────────────────────────────────────────────────────── */

interface AdminAcademyCourseEditorProps {
  /** The course being edited, or null when creating a new one. */
  initial: AcademyCourseRow | null;
  /** All courses, for the prerequisite picker. */
  allCourses: AcademyCourseRow[];
  saving: boolean;
  deleting?: boolean;
  onCancel: () => void;
  onSave: (input: AcademyCourseInput) => Promise<void>;
  onDelete?: () => void;
}

export default function AdminAcademyCourseEditor({
  initial,
  allCourses,
  saving,
  deleting = false,
  onCancel,
  onSave,
  onDelete,
}: AdminAcademyCourseEditorProps) {
  const isNew = initial === null;
  const [draft, setDraft] = useState<DraftCourse>(() => toDraft(initial ?? undefined));
  const [error, setError] = useState<string | null>(null);

  const trackOptions = trackOptionsFor(draft.track);

  const patch = <K extends keyof DraftCourse>(field: K, value: DraftCourse[K]) =>
    setDraft((current) => ({ ...current, [field]: value }));

  const patchBlock = (index: number, patchObj: Partial<DraftBlock>) =>
    setDraft((current) => ({
      ...current,
      blocks: current.blocks.map((block, i) => (i === index ? { ...block, ...patchObj } : block)),
    }));

  const moveBlock = (index: number, direction: -1 | 1) =>
    setDraft((current) => {
      const next = [...current.blocks];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...current, blocks: next };
    });

  const patchSubmodule = (sIndex: number, patchObj: Partial<DraftSubmodule>) =>
    setDraft((current) => ({
      ...current,
      submodules: current.submodules.map((sm, i) => (i === sIndex ? { ...sm, ...patchObj } : sm)),
    }));

  const moveSubmodule = (sIndex: number, direction: -1 | 1) =>
    setDraft((current) => {
      const next = [...current.submodules];
      const target = sIndex + direction;
      if (target < 0 || target >= next.length) return current;
      [next[sIndex], next[target]] = [next[target], next[sIndex]];
      return { ...current, submodules: next };
    });

  const patchSubBlock = (sIndex: number, bIndex: number, patchObj: Partial<DraftBlock>) =>
    setDraft((current) => ({
      ...current,
      submodules: current.submodules.map((sm, i) =>
        i === sIndex
          ? { ...sm, blocks: sm.blocks.map((block, j) => (j === bIndex ? { ...block, ...patchObj } : block)) }
          : sm,
      ),
    }));

  const moveSubBlock = (sIndex: number, bIndex: number, direction: -1 | 1) =>
    setDraft((current) => ({
      ...current,
      submodules: current.submodules.map((sm, i) => {
        if (i !== sIndex) return sm;
        const next = [...sm.blocks];
        const target = bIndex + direction;
        if (target < 0 || target >= next.length) return sm;
        [next[bIndex], next[target]] = [next[target], next[bIndex]];
        return { ...sm, blocks: next };
      }),
    }));

  const patchSubQuestion = (sIndex: number, qIndex: number, field: keyof DraftQuestion, value: string | number) =>
    setDraft((current) => ({
      ...current,
      submodules: current.submodules.map((sm, i) =>
        i === sIndex
          ? { ...sm, quiz: sm.quiz.map((q, j) => (j === qIndex ? { ...q, [field]: value } : q)) }
          : sm,
      ),
    }));

  const patchSubOption = (sIndex: number, qIndex: number, oIndex: number, value: string) =>
    setDraft((current) => ({
      ...current,
      submodules: current.submodules.map((sm, i) =>
        i === sIndex
          ? {
              ...sm,
              quiz: sm.quiz.map((q, j) =>
                j === qIndex
                  ? { ...q, options: q.options.map((option, k) => (k === oIndex ? value : option)) }
                  : q,
              ),
            }
          : sm,
      ),
    }));

  const patchQuestion = (index: number, field: keyof DraftQuestion, value: string | number) =>
    setDraft((current) => ({
      ...current,
      quiz: current.quiz.map((q, i) => (i === index ? { ...q, [field]: value } : q)),
    }));

  const patchOption = (qIndex: number, oIndex: number, value: string) =>
    setDraft((current) => ({
      ...current,
      quiz: current.quiz.map((q, i) =>
        i === qIndex
          ? { ...q, options: q.options.map((option, j) => (j === oIndex ? value : option)) }
          : q,
      ),
    }));

  const patchResource = (index: number, field: keyof DraftResource, value: string) =>
    setDraft((current) => ({
      ...current,
      resources: current.resources.map((r, i) => (i === index ? { ...r, [field]: value } : r)),
    }));

  const submit = () => {
    setError(null);
    try {
      void onSave(validateDraft(draft, isNew));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the entered values.");
    }
  };

  // Live preview model (unvalidated — preview what is typed so far).
  const previewBlocks = useMemo(() => previewBlocksOf(draft.blocks), [draft.blocks]);
  const previewSubmodules: CourseSubmodule[] = useMemo(
    () =>
      draft.submodules
        .map((sm, index) => ({
          id: `sm-${index + 1}`,
          title: sm.title.trim(),
          summary: sm.summary.trim() || undefined,
          blocks: previewBlocksOf(sm.blocks),
          quiz: sm.quiz
            .filter((q) => q.question.trim())
            .map((q) => ({
              question: q.question,
              options: q.options as [string, string, string, string],
              answer: q.answer,
              explain: q.explain,
            })),
        }))
        // Skip completely empty submodules so the preview mirrors the saved lesson.
        .filter((sm) => sm.title || sm.blocks.length > 0)
        .map((sm, index) => ({ ...sm, title: sm.title || `Submodule ${index + 1}` })),
    [draft.submodules],
  );
  const previewResources = draft.resources
    .map((r) => ({
      label: r.label.trim(),
      url: r.url.trim(),
      imageUrl: r.imageUrl.trim() || null,
      description: r.description.trim() || null,
    }))
    .filter((r) => r.label && isResourceUrl(r.url));
  const previewSteps = draft.stepsText.split("\n").map((l) => l.trim()).filter(Boolean);
  const previewTags = draft.tagsText.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={onCancel} disabled={saving}>
            <ArrowLeft className="size-4" aria-hidden="true" /> All courses
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold tracking-tight sm:text-2xl">
              {isNew ? "New Academy course" : draft.title || "Edit course"}
            </h1>
            <p className="text-xs text-muted-foreground">
              {isNew
                ? "Build the lesson — details, video, content blocks, quiz. It stays a draft until you publish it."
                : `Course id ${initial?.id} — the id cannot change after creation.`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={draft.published ? "success" : "outline"}>
            {draft.published ? "Published" : "Draft"}
          </Badge>
          <Button type="button" onClick={submit} disabled={saving} className="gap-2">
            {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Save className="size-4" aria-hidden="true" />}
            {saving ? "Saving…" : isNew ? "Create course" : "Save changes"}
          </Button>
        </div>
      </header>

      {error ? <ErrorNotice>{error}</ErrorNotice> : null}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-3">
        {/* ── Main column: the course itself ── */}
        <div className="flex min-w-0 flex-col gap-5 xl:col-span-2">
          <SectionCard title="Course details" description="Identity and placement on the public /academy page.">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                id="course-id"
                label="Course id (slug)"
                hint="Lowercase letters, numbers and dashes. Used in progress rows; cannot change later."
              >
                <Input
                  id="course-id"
                  value={draft.id}
                  disabled={!isNew || saving}
                  placeholder="e.g. earth-observation"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => patch("id", event.target.value)}
                />
              </Field>
              <Field id="course-title" label="Title">
                <Input
                  id="course-title"
                  value={draft.title}
                  placeholder="e.g. Earth Observation surveys"
                  onChange={(event) => patch("title", event.target.value)}
                />
              </Field>
            </div>
            <Field id="course-summary" label="Summary" hint="One or two sentences shown on the lesson card.">
              <Textarea
                id="course-summary"
                rows={2}
                value={draft.summary}
                onChange={(event) => patch("summary", event.target.value)}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field id="course-track" label="Track">
                <Select value={draft.track} onValueChange={(value) => patch("track", value)}>
                  <SelectTrigger id="course-track">
                    <SelectValue placeholder="Choose a track" />
                  </SelectTrigger>
                  <SelectContent>
                    {trackOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="course-level" label="Level">
                <Select value={draft.level} onValueChange={(value) => patch("level", value)}>
                  <SelectTrigger id="course-level">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LEVELS.map((level) => (
                      <SelectItem key={level.value} value={level.value}>
                        {level.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="course-minutes" label="Minutes" hint="Reading time on the lesson card.">
                <Input
                  id="course-minutes"
                  type="number"
                  min={1}
                  value={draft.minutes}
                  onChange={(event) => patch("minutes", event.target.value)}
                />
              </Field>
              <Field id="course-sort" label="Display order" hint="Lower numbers appear first.">
                <Input
                  id="course-sort"
                  type="number"
                  value={draft.sort}
                  onChange={(event) => patch("sort", event.target.value)}
                />
              </Field>
            </div>
            <Field
              id="course-prerequisite"
              label="Prerequisite (learning path)"
              hint="Learners must pass this course's quiz before this one unlocks. Leave empty for an open course."
            >
              <Select
                value={draft.prerequisiteId || "none"}
                onValueChange={(value) => patch("prerequisiteId", value === "none" ? "" : value)}
              >
                <SelectTrigger id="course-prerequisite">
                  <SelectValue placeholder="No prerequisite" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No prerequisite — open to everyone</SelectItem>
                  {allCourses
                    .filter((course) => course.id !== draft.id)
                    .map((course) => (
                      <SelectItem key={course.id} value={course.id}>
                        {course.title} ({course.id})
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              id="course-tags"
              label="Tags"
              hint="Comma-separated, max 8 — shown as chips on the lesson card (e.g. gis, credits, billing)."
            >
              <Input
                id="course-tags"
                value={draft.tagsText}
                placeholder="e.g. gis, credits"
                autoComplete="off"
                onChange={(event) => patch("tagsText", event.target.value)}
              />
            </Field>
          </SectionCard>

          <SectionCard
            title="Hero video"
            description="Paste a YouTube link (watch, share or shorts) — it embeds at the top of the lesson. Any other https URL renders as a video link card."
            action={<Video className="size-4 text-muted-foreground" aria-hidden="true" />}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="course-video-url" label="Video URL">
                <Input
                  id="course-video-url"
                  value={draft.videoUrl}
                  placeholder="https://www.youtube.com/watch?v=…"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => patch("videoUrl", event.target.value)}
                />
              </Field>
              <Field id="course-video-title" label="Video title (optional)">
                <Input
                  id="course-video-title"
                  value={draft.videoTitle}
                  placeholder="e.g. Queueing an EO survey — 4 min"
                  onChange={(event) => patch("videoTitle", event.target.value)}
                />
              </Field>
            </div>
            {draft.videoUrl.trim() ? (
              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Eye className="size-3.5" aria-hidden="true" /> Preview
                </p>
                <CourseHeroVideo url={draft.videoUrl} title={draft.videoTitle} />
              </div>
            ) : null}
          </SectionCard>

          <SectionCard
            title="Content blocks"
            description="The lesson body — mix paragraphs, headings, lists, inline videos, images and callouts, and reorder them freely."
            action={
              <div className="flex flex-wrap gap-1.5">
                {BLOCK_TYPES.map((blockType) => (
                  <Button
                    key={blockType.value}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1 px-2 text-[11px]"
                    onClick={() =>
                      setDraft((current) => ({ ...current, blocks: [...current.blocks, emptyBlock(blockType.value)] }))
                    }
                  >
                    {blockType.icon} {blockType.label}
                  </Button>
                ))}
              </div>
            }
          >
            {draft.blocks.length === 0 ? (
              <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
                No content blocks yet — add a paragraph, heading, list, video, image or callout above.
              </p>
            ) : null}
            {draft.blocks.map((block, index) => (
              <BlockFieldset
                key={index}
                block={block}
                index={index}
                total={draft.blocks.length}
                idPrefix={`block-${index}`}
                label={`Block ${index + 1}`}
                onPatch={(patchObj) => patchBlock(index, patchObj)}
                onMove={(direction) => moveBlock(index, direction)}
                onRemove={() =>
                  setDraft((current) => ({
                    ...current,
                    blocks: current.blocks.filter((_, i) => i !== index),
                  }))
                }
              />
            ))}
          </SectionCard>

          <SectionCard
            title="Submodules"
            description="Split the course into ordered submodules — e.g. a management course into People, Money and Delivery. Each submodule has its own title, summary and content blocks, shown as collapsible sections inside the lesson."
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() =>
                  setDraft((current) => ({ ...current, submodules: [...current.submodules, emptySubmodule()] }))
                }
              >
                <Plus className="size-3.5" aria-hidden="true" /> Add submodule
              </Button>
            }
          >
            {draft.submodules.length === 0 ? (
              <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
                No submodules — the lesson renders its content blocks as one body. Add a submodule to
                split it into titled sections.
              </p>
            ) : null}
            {draft.submodules.map((submodule, sIndex) => (
              <fieldset key={sIndex} className="space-y-3 rounded-lg border bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-2">
                  <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Submodule {sIndex + 1}
                  </legend>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0"
                      aria-label={`Move submodule ${sIndex + 1} up`}
                      disabled={sIndex === 0}
                      onClick={() => moveSubmodule(sIndex, -1)}
                    >
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0"
                      aria-label={`Move submodule ${sIndex + 1} down`}
                      disabled={sIndex === draft.submodules.length - 1}
                      onClick={() => moveSubmodule(sIndex, 1)}
                    >
                      <ArrowDown className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs text-destructive"
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          submodules: current.submodules.filter((_, i) => i !== sIndex),
                        }))
                      }
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" /> Remove
                    </Button>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    value={submodule.title}
                    placeholder="Submodule title — e.g. Managing people"
                    aria-label={`Submodule ${sIndex + 1} title`}
                    onChange={(event) => patchSubmodule(sIndex, { title: event.target.value })}
                  />
                  <Input
                    value={submodule.summary}
                    placeholder="One-line summary (optional)"
                    aria-label={`Submodule ${sIndex + 1} summary`}
                    onChange={(event) => patchSubmodule(sIndex, { summary: event.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-muted-foreground">Submodule content blocks</p>
                    <div className="flex flex-wrap gap-1.5">
                      {BLOCK_TYPES.map((blockType) => (
                        <Button
                          key={blockType.value}
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-6 gap-1 px-1.5 text-[10px]"
                          onClick={() =>
                            patchSubmodule(sIndex, {
                              blocks: [...submodule.blocks, emptyBlock(blockType.value)],
                            })
                          }
                        >
                          {blockType.icon} {blockType.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                  {submodule.blocks.map((block, bIndex) => (
                    <BlockFieldset
                      key={bIndex}
                      block={block}
                      index={bIndex}
                      total={submodule.blocks.length}
                      idPrefix={`sm-${sIndex}-block-${bIndex}`}
                      label={`Submodule ${sIndex + 1} block ${bIndex + 1}`}
                      onPatch={(patchObj) => patchSubBlock(sIndex, bIndex, patchObj)}
                      onMove={(direction) => moveSubBlock(sIndex, bIndex, direction)}
                      onRemove={() =>
                        patchSubmodule(sIndex, {
                          blocks: submodule.blocks.filter((_, j) => j !== bIndex),
                        })
                      }
                    />
                  ))}
                </div>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-muted-foreground">
                      Submodule questions — learners answer these inside this module
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 gap-1 px-1.5 text-[10px]"
                      onClick={() =>
                        patchSubmodule(sIndex, {
                          quiz: [...submodule.quiz, { question: "", options: ["", "", "", ""], answer: 0, explain: "" }],
                        })
                      }
                    >
                      <Plus className="size-3" aria-hidden="true" /> Add question
                    </Button>
                  </div>
                  {submodule.quiz.map((question, qIndex) => (
                    <QuestionFieldset
                      key={qIndex}
                      question={question}
                      qIndex={qIndex}
                      onPatchQuestion={(field, value) => patchSubQuestion(sIndex, qIndex, field, value)}
                      onPatchOption={(oIndex, value) => patchSubOption(sIndex, qIndex, oIndex, value)}
                      onRemove={() =>
                        patchSubmodule(sIndex, {
                          quiz: submodule.quiz.filter((_, j) => j !== qIndex),
                        })
                      }
                    />
                  ))}
                </div>
              </fieldset>
            ))}
          </SectionCard>

          <SectionCard
            title="Walkthrough steps"
            description="Numbered steps of the tool the lesson is about — one per line (optional when content blocks carry the lesson)."
          >
            <Textarea
              id="course-steps"
              rows={5}
              value={draft.stepsText}
              placeholder={"Open a project, then Earth Observation → New survey…\nSet the centre latitude/longitude and AOI…"}
              onChange={(event) => patch("stepsText", event.target.value)}
            />
          </SectionCard>

          <SectionCard
            title="Quiz"
            description="Final course quiz — learners must answer every question correctly to pass (100%). Optional when the course has submodules: each submodule then carries its own questions below."
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() =>
                  setDraft((current) => ({
                    ...current,
                    quiz: [...current.quiz, { question: "", options: ["", "", "", ""], answer: 0, explain: "" }],
                  }))
                }
              >
                <Plus className="size-3.5" aria-hidden="true" /> Add question
              </Button>
            }
          >
            {draft.quiz.map((question, qIndex) => (
              <QuestionFieldset
                key={qIndex}
                question={question}
                qIndex={qIndex}
                onPatchQuestion={(field, value) => patchQuestion(qIndex, field, value)}
                onPatchOption={(oIndex, value) => patchOption(qIndex, oIndex, value)}
                onRemove={() =>
                  setDraft((current) => ({
                    ...current,
                    quiz: current.quiz.filter((_, i) => i !== qIndex),
                  }))
                }
              />
            ))}
          </SectionCard>

          <SectionCard
            title="Resources"
            description="External links attached under the lesson — downloads, docs, the tool itself."
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() =>
                  setDraft((current) => ({
                    ...current,
                    resources: [...current.resources, { label: "", url: "", imageUrl: "", description: "" }],
                  }))
                }
              >
                <Plus className="size-3.5" aria-hidden="true" /> Add resource
              </Button>
            }
          >
            {draft.resources.length === 0 ? (
              <p className="text-sm text-muted-foreground">No resources yet.</p>
            ) : null}
            {draft.resources.map((resource, index) => (
              <div key={index} className="flex items-end gap-2">
                <div className="grid flex-1 gap-2 sm:grid-cols-2">
                  <Input
                    value={resource.label}
                    placeholder="Label — e.g. Survey credit rate card"
                    aria-label={`Resource ${index + 1} label`}
                    onChange={(event) => patchResource(index, "label", event.target.value)}
                  />
                  <Input
                    value={resource.url}
                    placeholder="https://… or /paper/…"
                    aria-label={`Resource ${index + 1} URL`}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => patchResource(index, "url", event.target.value)}
                  />
                  <Input
                    value={resource.imageUrl}
                    placeholder="Picture URL — e.g. /images/market/drone.jpg"
                    aria-label={`Resource ${index + 1} picture URL`}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => patchResource(index, "imageUrl", event.target.value)}
                  />
                  <Input
                    value={resource.description}
                    placeholder="One-line description shown under the label"
                    aria-label={`Resource ${index + 1} description`}
                    onChange={(event) => patchResource(index, "description", event.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 w-9 shrink-0 p-0 text-destructive"
                  aria-label={`Remove resource ${index + 1}`}
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      resources: current.resources.filter((_, i) => i !== index),
                    }))
                  }
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              </div>
            ))}
          </SectionCard>
        </div>

        {/* ── Sidebar: settings + live preview ── */}
        <div className="flex min-w-0 flex-col gap-5 xl:col-span-1">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Publishing</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-4 rounded-lg border px-3 py-3">
                <div className="space-y-1">
                  <Label htmlFor="editor-published">Published</Label>
                  <p className="text-xs text-muted-foreground">
                    Published courses appear immediately on /academy for everyone.
                  </p>
                </div>
                <Switch
                  id="editor-published"
                  checked={draft.published}
                  onCheckedChange={(checked) => patch("published", checked)}
                />
              </div>
              {!isNew && onDelete ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full gap-2 text-destructive"
                  disabled={deleting || saving}
                  onClick={onDelete}
                >
                  {deleting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Trash2 className="size-4" aria-hidden="true" />}
                  Delete this course
                </Button>
              ) : null}
              {!isNew && initial ? (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  Created {new Date(initial.created_at).toLocaleDateString(undefined, { dateStyle: "medium" })}
                  {initial.updated_at ? ` · updated ${new Date(initial.updated_at).toLocaleDateString(undefined, { dateStyle: "medium" })}` : ""}
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Eye className="size-4 text-primary" aria-hidden="true" /> Live preview
              </CardTitle>
            </CardHeader>
            <CardContent className="max-h-[560px] space-y-3 overflow-y-auto">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary" className="text-[10px] capitalize">{draft.level}</Badge>
                {previewTags.map((tag) => (
                  <Badge key={tag} variant="outline" className="text-[10px]">{tag}</Badge>
                ))}
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {draft.minutes || "?"} min
                </span>
              </div>
              <h3 className="text-sm font-semibold text-foreground">
                {draft.title || "Untitled course"}
              </h3>
              {draft.summary.trim() ? (
                <p className="text-sm text-muted-foreground">{draft.summary}</p>
              ) : null}
              <CourseHeroVideo url={draft.videoUrl} title={draft.videoTitle} />
              {previewBlocks.length > 0 ? <CourseBlocks blocks={previewBlocks} /> : null}
              {previewSubmodules.length > 0 ? <CourseSubmodules submodules={previewSubmodules} /> : null}
              {previewSteps.length > 0 ? (
                <ol className="list-decimal space-y-1 pl-5 text-sm leading-snug text-foreground">
                  {previewSteps.map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
              ) : null}
              <CourseResources resources={previewResources} />
              <p className="border-t border-border pt-3 text-[11px] text-muted-foreground">
                {draft.quiz.length} quiz question{draft.quiz.length === 1 ? "" : "s"} · pass mark 100%
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
