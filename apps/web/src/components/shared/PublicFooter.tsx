import { Link } from "react-router-dom";
import { BrandMark } from "../brand/BrandMark.tsx";
import { WHITE_PAPER_URL } from "@/config/links";

/**
 * Minimal footer for the last public chrome (the shared-survey token view):
 * the brand, the tagline and the product line, plus the paper link. The marketing links are gone
 * with the public site; the description surfaces live in their own
 * repositories (sitesurveyor-portfolio, sitesurveyor-marketplace,
 * sitesurveyor-academy).
 */
export function PublicFooter() {
  return (
    <footer className="public-site-footer">
      <div className="public-site-footer-grid">
        <div className="public-site-footer-brand">
          <Link to="/" aria-label="SiteSurveyor home" className="web3-brand">
            <BrandMark className="web3-brand-logo" />
            <span className="web3-brand-name">SiteSurveyor</span>
          </Link>
          <p>Plan the work.<br />Prove the survey.</p>
          <span>An open-source initiative for safer digital surveying.</span>
        </div>
      </div>
      <div className="public-site-footer-bottom">
        <span>A product of <strong>Eineva Incorporated</strong></span>
        <a href={WHITE_PAPER_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2">White paper</a>
        <span>© {new Date().getFullYear()} SiteSurveyor</span>
      </div>
    </footer>
  );
}
