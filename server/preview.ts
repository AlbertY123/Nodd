/** What a chat shows under the link before anyone opens it. Only says what the page itself says to anyone with the link. */
import type { PhoneView } from "./types.ts";

const safe = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function withPreview(html: string, address: string, plan: PhoneView["plan"] | null): string {
  const { origin, pathname } = new URL(address);
  const starter = plan?.friends.find((f) => f.starter)?.name;
  const title = plan ? `${plan.what}, around ${plan.where}` : "Get the group chat to agree";
  const text = plan
    ? `${starter ? `${starter} started a plan. ` : ""}Say when you're free and what works for you. The others never see your answers.`
    : "Everyone says what works for them in private. Nodd finds one real plan you can all make.";
  const tags = Object.entries({ "og:site_name": "Nodd", "og:type": "website", "og:title": title, "og:description": text, "og:url": origin + pathname, "og:image": `${origin}/preview.png`, "og:image:width": "1200", "og:image:height": "630" });
  return html.replace("<!-- preview -->", () => [
    ...tags.map(([name, value]) => `<meta property="${name}" content="${safe(value)}" />`),
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="description" content="${safe(text)}" />`,
    // A plan is for the people who were sent it, not for search engines.
    ...(plan ? [`<meta name="robots" content="noindex" />`] : []),
  ].join("\n    "));
}
