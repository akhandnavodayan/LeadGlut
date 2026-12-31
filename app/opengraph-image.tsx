import { renderSocialCardImage } from "../components/seo/SocialCardImage";

export const alt = "LeadGlut — Verified B2B & Local Business Leads, CRM & WhatsApp Outreach";
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = "image/png";

export default function OpenGraphImage() {
  return renderSocialCardImage();
}
