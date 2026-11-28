import type { ReactNode } from "react";
import { PublicSection } from "./PublicSection.tsx";
import { SurveyPhoto } from "./SurveyPhoto.tsx";
import type { SurveyPhotoKey } from "../../lib/content/surveyPhotos.ts";

interface PublicHeroProps {
  id: string;
  title: string;
  description: string;
  /** Optional field photography beside the copy; omit it for a text-only opening. */
  image?: SurveyPhotoKey;
  children?: ReactNode;
}

/** A shared editorial opening: concise orientation, optionally beside purposeful field photography. */
export function PublicHero({ id, title, description, image, children }: PublicHeroProps) {
  return (
    <PublicSection aria-labelledby={id} className="public-editorial-hero">
      <div className={image ? "public-editorial-grid" : "public-editorial-grid public-editorial-grid--text"}>
        <div className="public-editorial-copy">
          <h1 id={id}>{title}</h1>
          <p>{description}</p>
        </div>
        {image ? <SurveyPhoto image={image} className="public-editorial-photo" eager /> : null}
      </div>
      {children ? <div className="public-editorial-extra">{children}</div> : null}
    </PublicSection>
  );
}
