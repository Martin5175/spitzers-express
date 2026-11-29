import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest & { share_target: object } {
  return {
    name: "Spitzer's Express",
    short_name: "Spitzer's",
    start_url: "/",
    display: "standalone",
    background_color: "#fffbe3",
    theme_color: "#ef4c23",
    // Android: lets "Share" in WhatsApp send a message straight into the app
    share_target: { action: "/voice", method: "GET", params: { title: "title", text: "text", url: "url" } },
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
