import { cn } from "@/lib/utils";
import { passwordStrength, type StrengthTone } from "@/lib/auth/password-strength";

const TONE_CLASS: Record<StrengthTone, string> = {
  poor: "bg-destructive",
  weak: "bg-[var(--sem-warning)]",
  normal: "bg-[var(--sem-warning)]",
  good: "bg-[var(--sem-success)]",
  strong: "bg-[var(--sem-success)]",
};

/**
 * The strength meter under the password field on sign-up, after the Mantis
 * register template: a short rounded bar and its label on one line.
 *
 * The template paints an 85 × 8px bar in the palette colour for the level.
 * Here the bar keeps that measure and takes the semantic tokens instead, so
 * "poor" is the same red as every other error in the app.
 *
 * It is `aria-hidden`: the same information is already available to a screen
 * reader through the password field's own `aria-describedby` hint, and a meter
 * that announces itself on every keystroke is noise rather than help.
 */
export function PasswordStrengthMeter({
  password,
  className,
}: {
  password: string;
  className?: string;
}) {
  const { label, tone } = passwordStrength(password);

  return (
    <div className={cn("flex items-center gap-2", className)} aria-hidden="true">
      <div className="h-2 w-[85px] shrink-0 overflow-hidden rounded-full bg-muted">
        <div
          data-tone={tone}
          className={cn(
            "h-full rounded-full transition-[width,background-color] duration-200",
            TONE_CLASS[tone],
          )}
          style={{ width: `${Math.max(8, (passwordStrength(password).score / 5) * 100)}%` }}
        />
      </div>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
    </div>
  );
}
