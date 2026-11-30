import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/layout/LegalPage";

/** Public home page for Google's OAuth branding review (the app itself is behind a login). */
export const Route = createFileRoute("/about")({
  head: () => ({ meta: [{ title: "Inverk Clips" }, { name: "description", content: "Inverk Clips — a private studio that turns live-stream highlights into vertical short videos." }] }),
  component: () => (
    <LegalPage title="Inverk Clips" updated="30 November 2026">
      <p>Inverk Clips is a private studio operated by its owner. It watches live streams the owner follows, cuts the strongest moments into vertical short videos with subtitles, and publishes them to the owner's own TikTok and YouTube channels.</p>
      <h2>How it uses YouTube</h2>
      <ul>
        <li>The owner connects his own YouTube channels with Google sign-in (scope <code>youtube</code>).</li>
        <li>The app uploads the finished Shorts to those channels and reads their basic statistics (views, likes) to show results.</li>
        <li>It does not access other users' data, comments or private content.</li>
      </ul>
      <p><a className="underline" href="/privacy">Privacy Policy</a> · <a className="underline" href="/terms">Terms of Service</a> · reach@inverk.tech</p>
    </LegalPage>
  ),
});
