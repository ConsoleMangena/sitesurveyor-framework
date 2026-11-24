import { useMemo, useRef, useState } from "react";
import {
  Award,
  Camera,
  DollarSign,
  Globe,
  ImagePlus,
  Images,
  Loader2,
  Phone,
  Save,
  Sparkles,
  Trash2,
  User,
  Wrench,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { ComboboxField } from "@/components/templates/ComboboxField.tsx";
import { DialogTemplate } from "@/components/templates/DialogTemplate.tsx";
import { ProfilePortfolioTemplate } from "@/components/templates/ProfilePortfolioTemplate.tsx";
import { cn } from "@/lib/utils";
import { getCurrentSession } from "../../../lib/auth/session.ts";
import { useAsyncAction } from "../../../hooks/useAsyncAction.ts";
import {
  getProfessionalByWorkspace,
  upsertProfessionalProfile,
  createPortfolioItem,
  deletePortfolioItem,
  listPortfolioItems,
  type PortfolioItemRow,
  type ProfessionalRow,
} from "../../../lib/repositories/professionals.ts";
import {
  portfolioMediaUrl,
  removePortfolioMedia,
  uploadPortfolioMedia,
} from "../../../lib/repositories/portfolioMedia.ts";
import {
  generatePortfolioDraft,
  type PortfolioShowcaseSuggestion,
} from "@/lib/repositories/portfolioAi.ts";

const DISCIPLINES = [
  "Land Surveying",
  "Geomatics",
  "Engineering Surveying",
  "Geodesy",
  "Hydrographic Surveying",
  "Mine Surveying",
];

const AVAILABILITY_OPTIONS = ["Available", "Busy", "Available Soon"];
const RATE_PER_OPTIONS = ["hour", "day", "project"];
const CURRENCIES = ["USD", "ZAR", "EUR", "GBP"];

interface ProfessionalPortfolioCardProps {
  workspaceId: string;
  userName?: string;
}

interface MediaSelection {
  path: string | null;
  url: string | null;
}

const NO_MEDIA: MediaSelection = { path: null, url: null };

function parseNumber(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function arrayToText(value: string[] | null | undefined): string {
  return (value ?? []).join(", ");
}

function textToArray(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ProfessionalPortfolioCard({
  workspaceId,
  userName,
}: ProfessionalPortfolioCardProps) {
  const [profile, setProfile] = useState<ProfessionalRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [discipline, setDiscipline] = useState("Land Surveying");
  const [experience, setExperience] = useState("");
  const [location, setLocation] = useState("");
  const [rate, setRate] = useState("");
  const [ratePer, setRatePer] = useState("hour");
  const [currency, setCurrency] = useState("USD");
  const [availability, setAvailability] = useState("Available");
  const [bio, setBio] = useState("");
  const [skills, setSkills] = useState("");
  const [certifications, setCertifications] = useState("");
  const [isAvailable, setIsAvailable] = useState(false);

  const [avatarMedia, setAvatarMedia] = useState<MediaSelection>(NO_MEDIA);
  const [bannerMedia, setBannerMedia] = useState<MediaSelection>(NO_MEDIA);
  const [showcaseItems, setShowcaseItems] = useState<PortfolioItemRow[]>([]);
  const [uploadingKind, setUploadingKind] = useState<
    "avatar" | "banner" | "showcase" | null
  >(null);
  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemYear, setNewItemYear] = useState("");
  const [newItemDescription, setNewItemDescription] = useState("");
  const [newItemFile, setNewItemFile] = useState<File | null>(null);
  const [newItemPreview, setNewItemPreview] = useState<string | null>(null);

  // AI portfolio studio (Mistral, billed in credits).
  const [aiOpen, setAiOpen] = useState(false);
  const [aiBrief, setAiBrief] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiShowcase, setAiShowcase] = useState<PortfolioShowcaseSuggestion[]>([]);

  const avatarInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);
  const itemInputRef = useRef<HTMLInputElement>(null);
  // Paths currently in the DB — replaced/deleted files are cleaned up on save.
  const originalAvatarPathRef = useRef<string | null>(null);
  const originalBannerPathRef = useRef<string | null>(null);

  const loadProfile = async () => {
    try {
      setLoading(true);
      const [data, session] = await Promise.all([
        getProfessionalByWorkspace(workspaceId),
        getCurrentSession(),
      ]);
      setProfile(data);
      setSessionEmail(session?.user?.email ?? null);
      if (data) {
        setName(data.name);
        setTitle(data.title);
        setDiscipline(data.discipline);
        setExperience(data.experience);
        setLocation(data.location);
        setRate(String(data.rate ?? ""));
        setRatePer(data.rate_per);
        setCurrency(data.currency);
        setAvailability(data.availability);
        setBio(data.bio ?? "");
        setSkills(arrayToText(data.skills));
        setCertifications(arrayToText(data.certifications));
        setIsAvailable(data.availability === "Available");
        originalAvatarPathRef.current = data.avatar_path;
        originalBannerPathRef.current = data.banner_path;
        setAvatarMedia({
          path: data.avatar_path,
          url: portfolioMediaUrl(data.avatar_path),
        });
        setBannerMedia({
          path: data.banner_path,
          url: portfolioMediaUrl(data.banner_path),
        });
      } else {
        setName(userName ?? "");
        setShowcaseItems([]);
      }
      if (data) {
        const items = await listPortfolioItems(data.id);
        setShowcaseItems(items);
      }
    } catch (err: unknown) {
      setNotice({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to load profile.",
      });
    } finally {
      setLoading(false);
    }
  };

  useAsyncAction(loadProfile, [workspaceId, userName]);

  const handleSave = async () => {
    if (!name.trim() || !title.trim() || !discipline.trim()) {
      setNotice({ type: "error", message: "Name, title and discipline are required." });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const saved = await upsertProfessionalProfile(workspaceId, {
        name: name.trim(),
        title: title.trim(),
        discipline,
        experience: experience.trim(),
        location: location.trim(),
        rate: parseNumber(rate),
        rate_per: ratePer,
        currency,
        availability: isAvailable ? "Available" : availability,
        bio: bio.trim() || null,
        skills: textToArray(skills),
        certifications: textToArray(certifications),
        avatar_path: avatarMedia.path,
        banner_path: bannerMedia.path,
      });
      // Clean up files that were replaced or removed this session.
      const prevAvatar = originalAvatarPathRef.current;
      const prevBanner = originalBannerPathRef.current;
      if (prevAvatar && prevAvatar !== saved.avatar_path) {
        await removePortfolioMedia(prevAvatar);
      }
      if (prevBanner && prevBanner !== saved.banner_path) {
        await removePortfolioMedia(prevBanner);
      }
      originalAvatarPathRef.current = saved.avatar_path;
      originalBannerPathRef.current = saved.banner_path;
      setProfile(saved);
      setNotice({ type: "success", message: "Profile published and visible globally." });
    } catch (err: unknown) {
      setNotice({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save profile.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleMediaPick = async (
    file: File | undefined,
    kind: "avatar" | "banner",
  ) => {
    if (!file) return;
    setUploadingKind(kind);
    setNotice(null);
    try {
      const path = await uploadPortfolioMedia(file, workspaceId, kind);
      const next = { path, url: portfolioMediaUrl(path) };
      if (kind === "avatar") setAvatarMedia(next);
      else setBannerMedia(next);
    } catch (err: unknown) {
      setNotice({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to upload image.",
      });
    } finally {
      setUploadingKind(null);
    }
  };

  const handleAddShowcaseItem = async () => {
    if (!profile) return;
    if (showcaseItems.length >= 8) {
      setNotice({
        type: "error",
        message: "Showcase is full — 8 projects max. Remove one to add another.",
      });
      return;
    }
    if (!newItemTitle.trim()) {
      setNotice({ type: "error", message: "Give the project a title first." });
      return;
    }
    setUploadingKind("showcase");
    setNotice(null);
    try {
      const imagePath = newItemFile
        ? await uploadPortfolioMedia(newItemFile, workspaceId, "showcase")
        : null;
      const created = await createPortfolioItem({
        professional_id: profile.id,
        workspace_id: workspaceId,
        title: newItemTitle.trim(),
        year: newItemYear.trim() || null,
        description: newItemDescription.trim() || null,
        image_path: imagePath,
      });
      setShowcaseItems((prev) => [...prev, created]);
      setNewItemTitle("");
      setNewItemYear("");
      setNewItemDescription("");
      setNewItemFile(null);
      setNewItemPreview(null);
      if (itemInputRef.current) itemInputRef.current.value = "";
    } catch (err: unknown) {
      setNotice({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to add project.",
      });
    } finally {
      setUploadingKind(null);
    }
  };

  const handleDeleteShowcaseItem = async (id: string) => {
    try {
      await deletePortfolioItem(id);
      setShowcaseItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err: unknown) {
      setNotice({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to remove project.",
      });
    }
  };

  // The AI studio improves the profile the user has already written, so it
  // unlocks only once the required sections (name, title, discipline) are in.
  const requiredFilled = Boolean(
    name.trim() && title.trim() && discipline.trim(),
  );

  const skillTags = useMemo(() => textToArray(skills), [skills]);
  const certTags = useMemo(() => textToArray(certifications), [certifications]);

  const openAiStudio = () => {
    setAiError(null);
    setAiBrief(
      [
        discipline && `Discipline: ${discipline}`,
        experience && `Experience: ${experience}`,
        location && `Based in: ${location}`,
        skillTags.length > 0 && `Skills: ${skillTags.join(", ")}`,
        bio.trim() && `Current bio: ${bio.trim()}`,
      ]
        .filter(Boolean)
        .join("\n"),
    );
    setAiOpen(true);
  };

  const handleGenerate = async () => {
    setAiBusy(true);
    setAiError(null);
    try {
      const result = await generatePortfolioDraft({
        workspaceId,
        brief: aiBrief,
        current: {
          name,
          title,
          discipline,
          experience,
          location,
          rate,
          ratePer,
          currency,
          availability,
          bio,
          skills: skillTags,
          certifications: certTags,
          projects: showcaseItems.map((item) => ({
            title: item.title,
            year: item.year,
            description: item.description,
          })),
        },
      });
      const draft = result.portfolio;
      if (draft.title) setTitle(draft.title);
      if (draft.bio) setBio(draft.bio);
      if (draft.skills.length > 0) setSkills(draft.skills.join(", "));
      if (draft.certifications.length > 0) {
        setCertifications(draft.certifications.join(", "));
      }
      // Availability is the user's own call — the AI never overrides it.
      if (draft.rate !== null && !rate) setRate(String(draft.rate));
      setAiShowcase(draft.showcase);
      setAiOpen(false);
      setNotice({
        type: "success",
        message: `Mistral (${result.model}) improved your portfolio${
          result.remaining_balance !== null
            ? ` — ${result.remaining_balance} credits left`
            : ""
        }. Review the fields, then publish.`,
      });
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "Generation failed.");
    } finally {
      setAiBusy(false);
    }
  };


  const completeness = useMemo(() => {
    const fields = [
      name.trim(),
      title.trim(),
      discipline.trim(),
      experience.trim(),
      location.trim(),
      Number(rate) > 0,
      bio.trim().length >= 30,
      skillTags.length > 0,
      certTags.length > 0,
      !!avatarMedia.path,
      !!bannerMedia.path,
      showcaseItems.length > 0,
    ];
    const filled = fields.filter(Boolean).length;
    return Math.round((filled / fields.length) * 100);
  }, [
    name,
    title,
    discipline,
    experience,
    location,
    rate,
    bio,
    skillTags.length,
    certTags.length,
    avatarMedia.path,
    bannerMedia.path,
    showcaseItems.length,
  ]);

  const profilePreviewData = {
    name,
    title,
    discipline,
    experience,
    location,
    rate: Number(rate),
    ratePer,
    currency,
    availability,
    isAvailable,
    bio,
    skills: skillTags,
    certifications: certTags,
    email: sessionEmail,
    rating: profile?.rating ?? null,
    reviews: profile?.reviews ?? null,
    verified: profile?.is_verified ?? false,
    avatarUrl: avatarMedia.url,
    bannerUrl: bannerMedia.url,
    showcase: showcaseItems.map((item) => ({
      id: item.id,
      title: item.title,
      description: item.description,
      year: item.year,
      imageUrl: portfolioMediaUrl(item.image_path),
    })),
    fallbackInitials: userName,
  };

  return (
    <div className="space-y-6">
      {profile?.is_global && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="outline" className="gap-1"><Globe size={11} /> Global</Badge>
          <span>Your profile is published and visible in the professional registry.</span>
        </div>
      )}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">
          <Loader2 size={16} className="mr-2 animate-spin" /> Loading profile...
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
              {/* ── Form columns ─────────────────────────────────── */}
              <div className="min-w-0 space-y-6">
                {/* AI portfolio studio */}
                <Card className="gap-4 border-primary/25 bg-primary/[0.04]">
                  <CardHeader>
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <Sparkles size={15} />
                      </div>
                      <div>
                        <CardTitle className="text-base">AI portfolio studio</CardTitle>
                        <CardDescription>
                          Mistral improves the profile you&apos;ve already written.
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {requiredFilled ? (
                          <>
                            Costs <strong className="font-semibold text-foreground">5 SiteSurveyor credits</strong> per
                            run — it elevates what you&apos;ve already filled in, never invents
                            facts, and is billed before the model runs (refunded if it fails).
                          </>
                        ) : (
                          <>
                            Fill in <strong className="font-semibold text-foreground">Full name</strong>,{" "}
                            <strong className="font-semibold text-foreground">Professional title</strong> and{" "}
                            <strong className="font-semibold text-foreground">Discipline</strong> first —
                            Mistral improves the profile you&apos;ve already written.
                          </>
                        )}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 gap-2"
                        onClick={openAiStudio}
                        disabled={aiBusy || !requiredFilled}
                        title={requiredFilled ? undefined : "Fill the required sections first"}
                      >
                        <Sparkles size={14} />
                        Improve with Mistral AI
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                {/* Basic Information */}
                <Card className="gap-4">
                  <CardHeader>
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <User size={15} />
                      </div>
                      <div>
                        <CardTitle className="text-base">Basic Information</CardTitle>
                        <CardDescription>
                          Identity, discipline and experience.
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="pp-name">
                          Full name <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="pp-name"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="e.g. John Doe"
                          required
                          aria-required="true"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="pp-title">
                          Professional title <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="pp-title"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          placeholder="e.g. Principal Surveyor"
                          required
                          aria-required="true"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <ComboboxField
                          label="Discipline *"
                          value={discipline}
                          onChange={setDiscipline}
                          options={DISCIPLINES.map((d) => ({
                            value: d,
                            label: d,
                          }))}
                          placeholder="Select discipline"
                          emptyText="No disciplines found."
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="pp-experience">Experience</Label>
                        <Input
                          id="pp-experience"
                          value={experience}
                          onChange={(e) => setExperience(e.target.value)}
                          placeholder="e.g. 12 years"
                        />
                      </div>
                      <div className="space-y-1.5 sm:col-span-2">
                        <Label htmlFor="pp-location">Location</Label>
                        <Input
                          id="pp-location"
                          value={location}
                          onChange={(e) => setLocation(e.target.value)}
                          placeholder="e.g. Harare, Zimbabwe"
                        />
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Availability & Rate */}
                <Card className="gap-4">
                  <CardHeader>
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <DollarSign size={15} />
                      </div>
                      <div>
                        <CardTitle className="text-base">Availability & rate</CardTitle>
                        <CardDescription>
                          Status, pricing and currency.
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border bg-muted/30 p-3">
                      <div className="space-y-0.5">
                        <Label htmlFor="available-for-hire" className="text-sm font-medium">
                          Available for hire
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          Keep this on to appear in search results.
                        </p>
                      </div>
                      <Switch
                        id="available-for-hire"
                        checked={isAvailable}
                        onCheckedChange={setIsAvailable}
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="pp-availability">Availability status</Label>
                        <Select
                          value={availability}
                          onValueChange={setAvailability}
                          disabled={isAvailable}
                        >
                          <SelectTrigger id="pp-availability">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {AVAILABILITY_OPTIONS.map((a) => (
                              <SelectItem key={a} value={a}>
                                {a}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="pp-rate">Rate</Label>
                        <Input
                          id="pp-rate"
                          type="number"
                          min={0}
                          inputMode="decimal"
                          value={rate}
                          onChange={(e) => setRate(e.target.value)}
                          placeholder="0.00"
                        />
                        <p className="text-xs text-muted-foreground">
                          Leave 0 to hide pricing from your public profile.
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:col-span-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="pp-rate-per">Per</Label>
                          <Select value={ratePer} onValueChange={setRatePer}>
                            <SelectTrigger id="pp-rate-per">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {RATE_PER_OPTIONS.map((r) => (
                                <SelectItem key={r} value={r}>
                                  {r}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="pp-currency">Currency</Label>
                          <Select value={currency} onValueChange={setCurrency}>
                            <SelectTrigger id="pp-currency">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {CURRENCIES.map((c) => (
                                <SelectItem key={c} value={c}>
                                  {c}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* About You */}
                <Card className="gap-4">
                  <CardHeader>
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <Sparkles size={15} />
                      </div>
                      <div>
                        <CardTitle className="text-base">About You</CardTitle>
                        <CardDescription>
                          A short summary to win clients.
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-1.5">
                      <Label htmlFor="pp-bio">Bio</Label>
                      <Textarea
                        id="pp-bio"
                        rows={4}
                        value={bio}
                        onChange={(e) => setBio(e.target.value)}
                        placeholder="Short summary of your surveying background, strengths, and the types of projects you enjoy..."
                      />
                      <p className="text-xs text-muted-foreground">
                        {bio.length}/800 characters · aim for 150–300 — a rich bio
                        improves your search ranking.
                      </p>
                    </div>
                  </CardContent>
                </Card>

                {/* Skills & Certifications */}
                <Card className="gap-4">
                  <CardHeader>
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <Wrench size={15} />
                      </div>
                      <div>
                        <CardTitle className="text-base">Skills & certifications</CardTitle>
                        <CardDescription>
                          Keywords clients search for.
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="pp-skills">Skills</Label>
                        <Textarea
                          id="pp-skills"
                          rows={3}
                          value={skills}
                          onChange={(e) => setSkills(e.target.value)}
                          placeholder="Total Station, GNSS, Drone surveying, Least Squares..."
                        />
                        <p className="text-xs text-muted-foreground">
                          Separate skills with commas · {skillTags.length} added
                        </p>
                        {skillTags.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {skillTags.map((tag) => (
                              <Badge key={tag} variant="secondary" className="font-normal">
                                {tag}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="pp-certs">Certifications</Label>
                        <Textarea
                          id="pp-certs"
                          rows={3}
                          value={certifications}
                          onChange={(e) => setCertifications(e.target.value)}
                          placeholder="PLS, RICS, CST, SACQSP, PrEng..."
                        />
                        <p className="text-xs text-muted-foreground">
                          Separate certifications with commas · {certTags.length} added
                        </p>
                        {certTags.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {certTags.map((tag) => (
                              <Badge key={tag} variant="outline" className="gap-1 font-normal">
                                <Award size={10} /> {tag}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Photos & Showcase */}
                <Card className="gap-4">
                  <CardHeader>
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <Camera size={15} />
                      </div>
                      <div>
                        <CardTitle className="text-base">Photos & showcase</CardTitle>
                        <CardDescription>
                          Profile photo, cover banner and past work.
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[140px_1fr]">
                      <div className="space-y-1.5">
                        <Label>Profile photo</Label>
                        <button
                          type="button"
                          onClick={() => avatarInputRef.current?.click()}
                          disabled={uploadingKind !== null}
                          className="group relative block h-28 w-28 overflow-hidden rounded-full border-2 border-dashed bg-muted/40 transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                        >
                          {avatarMedia.url ? (
                            <img
                              src={avatarMedia.url}
                              alt="Profile"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
                              <User size={22} />
                              <span className="text-[10px] font-medium uppercase tracking-wide">
                                Upload
                              </span>
                            </span>
                          )}
                          {uploadingKind === "avatar" && (
                            <span className="absolute inset-0 flex items-center justify-center bg-background/70">
                              <Loader2 size={18} className="animate-spin" />
                            </span>
                          )}
                          {avatarMedia.url && uploadingKind !== "avatar" && (
                            <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                              <span className="rounded-full bg-white/95 px-2 py-1 text-[10px] font-semibold text-foreground">
                                Replace
                              </span>
                            </span>
                          )}
                        </button>
                        {avatarMedia.path && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs text-destructive hover:text-destructive"
                            onClick={() => setAvatarMedia(NO_MEDIA)}
                            disabled={uploadingKind !== null}
                          >
                            Remove
                          </Button>
                        )}
                        <input
                          ref={avatarInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            void handleMediaPick(e.target.files?.[0], "avatar");
                            e.target.value = "";
                          }}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label>Cover banner</Label>
                        <button
                          type="button"
                          onClick={() => bannerInputRef.current?.click()}
                          disabled={uploadingKind !== null}
                          className="group relative block h-28 w-full overflow-hidden rounded-none border-2 border-dashed bg-gradient-to-br from-primary/30 via-primary/15 to-primary/5 transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                        >
                          {bannerMedia.url && (
                            <img
                              src={bannerMedia.url}
                              alt=""
                              className="absolute inset-0 h-full w-full object-cover"
                            />
                          )}
                          {!bannerMedia.url && (
                            <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-xs font-medium text-primary">
                              <ImagePlus size={18} />
                              <span>Add a cover image</span>
                              <span className="text-[10px] font-normal text-muted-foreground">
                                1600px wide works best
                              </span>
                            </span>
                          )}
                          {uploadingKind === "banner" && (
                            <span className="absolute inset-0 flex items-center justify-center bg-background/70">
                              <Loader2 size={18} className="animate-spin" />
                            </span>
                          )}
                          {bannerMedia.url && uploadingKind !== "banner" && (
                            <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                              <span className="rounded-full bg-white/95 px-3 py-1 text-xs font-semibold text-foreground">
                                Replace banner
                              </span>
                            </span>
                          )}
                        </button>
                        {bannerMedia.path && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs text-destructive hover:text-destructive"
                            onClick={() => setBannerMedia(NO_MEDIA)}
                            disabled={uploadingKind !== null}
                          >
                            Remove banner
                          </Button>
                        )}
                        <input
                          ref={bannerInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            void handleMediaPick(e.target.files?.[0], "banner");
                            e.target.value = "";
                          }}
                        />
                      </div>
                    </div>

                    <Separator className="my-5" />

                    <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3 sm:p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Images size={15} /></span>
                          <div>
                            <p className="text-sm font-semibold text-foreground">Project showcase</p>
                            <p className="text-xs text-muted-foreground">Add visual proof of your best field work.</p>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full bg-background px-2 py-1 text-[10px] font-semibold tabular-nums text-muted-foreground ring-1 ring-border/70">{showcaseItems.length} / 8</span>
                      </div>
                      {showcaseItems.length > 0 ? (
                        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                          {showcaseItems.map((item) => (
                            <li
                              key={item.id}
                              className="group relative overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm transition-shadow hover:shadow-md"
                            >
                              <div className="relative aspect-[4/3]">
                                {item.image_path ? (
                                  <img
                                    src={portfolioMediaUrl(item.image_path) ?? undefined}
                                    alt={item.title}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <span className="flex h-full w-full items-center justify-center text-muted-foreground">
                                    <Images size={18} />
                                  </span>
                                )}
                                <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/0 to-transparent opacity-90" />
                                <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 p-2 text-left">
                                  <span className="line-clamp-1 text-[11px] font-semibold text-white">
                                    {item.title}
                                  </span>
                                  {item.year && (
                                    <span className="shrink-0 rounded-full bg-white/20 px-1.5 py-0.5 text-[9px] font-medium text-white backdrop-blur">
                                      {item.year}
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteShowcaseItem(item.id)}
                                  aria-label={`Remove project ${item.title}`}
                                  className="absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-destructive opacity-0 shadow-sm transition-opacity hover:bg-white group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                              {item.description && (
                                <p className="line-clamp-1 px-2 py-1.5 text-[11px] text-muted-foreground">
                                  {item.description}
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="rounded-xl border border-dashed border-border/80 bg-muted/20 p-6 text-center">
                          <span className="mx-auto flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><Images size={18} /></span>
                          <p className="mt-2 text-sm font-medium text-foreground">No projects added yet</p>
                          <p className="mt-1 text-xs text-muted-foreground">Add a title and optional photo to make your portfolio more credible.</p>
                        </div>
                      )}
                      {profile ? (
                        <div className="rounded-xl border border-dashed border-primary/30 bg-primary/[0.03] p-4">
                          {showcaseItems.length >= 8 ? (
                            <p className="text-xs text-muted-foreground">
                              Showcase is full (8/8). Remove a project to add another.
                            </p>
                          ) : (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_100px]">
                            <Input
                              placeholder="Project title (e.g. Mine haul road survey)"
                              value={newItemTitle}
                              onChange={(e) => setNewItemTitle(e.target.value)}
                            />
                            <Input
                              placeholder="Year"
                              value={newItemYear}
                              onChange={(e) => setNewItemYear(e.target.value.replace(/[^0-9]/g, ""))}
                              maxLength={4}
                              inputMode="numeric"
                            />
                          </div>
                          )}
                          <Textarea
                            rows={2}
                            placeholder="One or two lines about the project (optional)"
                            value={newItemDescription}
                            onChange={(e) => setNewItemDescription(e.target.value)}
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => itemInputRef.current?.click()}
                              disabled={uploadingKind !== null}
                              className="gap-2"
                            >
                              <ImagePlus size={14} />
                              {newItemFile ? newItemFile.name.slice(0, 24) : "Choose photo"}
                            </Button>
                            {newItemPreview && (
                              <img
                                src={newItemPreview}
                                alt=""
                                className="h-9 w-12 rounded border object-cover"
                              />
                            )}
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => void handleAddShowcaseItem()}
                              disabled={uploadingKind !== null || !newItemTitle.trim() || showcaseItems.length >= 8}
                              className="gap-2 ml-auto"
                            >
                              {uploadingKind === "showcase" ? (
                                <Loader2 size={14} className="animate-spin" />
                              ) : (
                                <ImagePlus size={14} />
                              )}
                              Add project
                            </Button>
                          </div>
                          <input
                            ref={itemInputRef}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0] ?? null;
                              setNewItemFile(file);
                              setNewItemPreview(file ? URL.createObjectURL(file) : null);
                              e.target.value = "";
                            }}
                          />
                          <p className="text-xs text-muted-foreground">
                            Projects appear in your public gallery. Photos are resized automatically.
                          </p>
                          {aiShowcase.length > 0 && (
                            <div className="space-y-1.5 border-t border-border/60 pt-3">
                              <p className="text-[11px] font-medium text-foreground">
                                Mistral suggests these projects — click one to fill the form:
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {aiShowcase.map((suggestion) => (
                                  <button
                                    key={suggestion.title}
                                    type="button"
                                    onClick={() => {
                                      setNewItemTitle(suggestion.title);
                                      setNewItemYear(suggestion.year);
                                      setNewItemDescription(suggestion.description);
                                    }}
                                    className="rounded-full border border-primary/30 bg-primary/5 px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-primary/10"
                                  >
                                    {suggestion.title}
                                    {suggestion.year ? ` · ${suggestion.year}` : ""}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                          Publish your profile first, then add past projects to your showcase gallery.
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* ── Summary rail ─────────────────────────────────── */}
              <aside className="h-fit space-y-6 lg:sticky lg:top-0">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <Images size={12} /> Live preview
                  </div>
                  <ProfilePortfolioTemplate profile={profilePreviewData} />
                </div>

                <Card className="gap-3">
                  <CardHeader className="py-0">
                    <CardTitle className="text-base">Completeness</CardTitle>
                    <CardDescription>
                      How ready your profile is to be discovered.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="py-0">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium">Profile completeness</span>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums",
                          completeness >= 80
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                            : completeness >= 40
                              ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                              : "bg-muted text-muted-foreground",
                        )}
                      >
                        {completeness}%
                      </span>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-background/80">
                      <div
                        className={cn(
                          "h-full rounded-full transition-all",
                          completeness >= 80
                            ? "bg-emerald-500"
                            : completeness >= 40
                              ? "bg-amber-500"
                              : "bg-primary/70",
                        )}
                        style={{ width: `${completeness}%` }}
                      />
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {completeness < 40
                        ? "Add more details to stand out to potential clients."
                        : completeness < 80
                          ? "Good start. A rich bio and contact info help you get hired."
                          : "Great portfolio — you're ready to be discovered."}
                    </p>
                  </CardContent>
                </Card>

                <div className="rounded-xl border border-dashed p-3 text-xs text-muted-foreground space-y-1">
                  <p className="font-medium text-foreground flex items-center gap-1.5">
                    <Phone size={12} /> Contact information
                  </p>
                  <p>
                    Your account email ({sessionEmail ?? "loading..."}) is shown on your public profile.
                    Add rate, location and bio so potential clients can reach out with confidence.
                  </p>
                </div>

                {notice && (
                  <div
                    className={`rounded-lg border px-4 py-3 text-sm ${
                      notice.type === "success"
                        ? "border-success/50 bg-success/10 text-success"
                        : "border-destructive/50 bg-destructive/10 text-destructive"
                    }`}
                  >
                    {notice.message}
                  </div>
                )}

                <div className="flex justify-end lg:justify-start">
                  <Button onClick={handleSave} disabled={saving} className="gap-2">
                    {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                    {profile ? "Update Portfolio" : "Publish Portfolio"}
                  </Button>
                </div>
              </aside>
        </div>
      )}

      <DialogTemplate
        open={aiOpen}
        onOpenChange={(open) => {
          setAiOpen(open);
          if (!open) setAiError(null);
        }}
        kicker="Mistral AI · 5 credits"
        icon={<Sparkles size={16} />}
        title="AI portfolio studio"
        description="Mistral improves the profile you've already filled in — sharper wording, better skills, gaps filled — while keeping your facts. Review every change before publishing."
        size="md"
        footerNote="Billed to this workspace's SiteSurveyor credits; refunded if generation fails."
        footer={(
          <>
            <Button variant="outline" onClick={() => setAiOpen(false)} disabled={aiBusy}>
              Cancel
            </Button>
            <Button onClick={() => void handleGenerate()} disabled={aiBusy} className="gap-2">
              {aiBusy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              Generate draft
            </Button>
          </>
        )}
      >
        <div className="space-y-1.5">
          <Label htmlFor="ai-brief">Your brief</Label>
          <Textarea
            id="ai-brief"
            rows={6}
            value={aiBrief}
            onChange={(e) => setAiBrief(e.target.value)}
            disabled={aiBusy}
            placeholder="Optional: what should the improved profile emphasise? e.g. UAV photogrammetry, fast turnaround, mine-site safety..."
          />
          <p className="text-xs text-muted-foreground">
            Your current profile is sent as the draft to improve — the AI keeps your
            facts and wording where they&apos;re good, and only fills the gaps.
          </p>
        </div>
        {aiError && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive">
            {aiError}
          </p>
        )}
      </DialogTemplate>
    </div>
  );
}