import AcademyExperience from "../../components/academy/AcademyExperience.tsx";
import { PublicHero } from "../../components/shared/PublicHero.tsx";
import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";
import { usePublicMeta } from "../../hooks/usePublicMeta.ts";
import { useAuthStore } from "../../lib/auth/auth-store.ts";
import { breadcrumbJsonLd } from "../../lib/seo/meta.ts";

/**
 * SiteSurveyor Academy — public at /academy, linked from the top bar like the
 * market. Courses are free to read; signing in unlocks the per-module quizzes,
 * progress tracking and the verifiable certificate.
 */
export default function PublicAcademyPage() {
  const user = useAuthStore((state) => state.user);

  usePublicMeta("/academy", {
    jsonLd: (origin) =>
      breadcrumbJsonLd(origin, [
        { name: "Home", path: "/" },
        { name: "Academy", path: "/academy" },
      ]),
  });

  return (
    <PublicPage section="Academy">
      <PublicHero
        id="academy-heading"
        title="SiteSurveyor Academy"
        description="Free, hands-on training that empowers you to master SiteSurveyor's modern tools. A quiz in every module, and a verifiable certificate when you finish the curriculum."
        image="receiver"
      />
      <PublicSection>
        <AcademyExperience userName={user ? user.name : null} />
      </PublicSection>
    </PublicPage>
  );
}
