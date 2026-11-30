import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/layout/LegalPage";

export const Route = createFileRoute("/privacy")({
  head: () => ({ meta: [{ title: "Privacy Policy — Inverk Clips" }, { name: "description", content: "How Inverk Clips handles data and YouTube access." }] }),
  component: () => (
    <LegalPage title="Privacy Policy" updated="30 November 2026">
      <p>Inverk Clips is a private tool operated by its owner to cut highlight clips from live streams and publish them to the owner's own social media channels. It is not offered to the public.</p>
      <h2>Data we access</h2>
      <ul>
        <li>Google / YouTube: with your consent (scope <code>youtube</code>) the app reads your channel's id, title and statistics and uploads videos you have chosen to publish to that channel. It does not read, modify or delete any other content.</li>
        <li>Public stream data (Twitch / YouTube Live status and chat) of channels the owner monitors.</li>
      </ul>
      <h2>Storage</h2>
      <p>OAuth refresh tokens are stored only on the owner's private server and are never shared or sent to third parties. Channel ids, titles and video statistics are stored in the app's database to show upload status.</p>
      <h2>Sharing</h2>
      <p>No personal data is sold or shared. Data is used only to operate the publishing features described above.</p>
      <h2>Revoking access</h2>
      <p>You can disconnect a channel in the app (the token is revoked) or remove access at any time at <a className="underline" href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.</p>
      <p>Inverk Clips' use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements, and the YouTube API Services Terms of Service (<a className="underline" href="https://www.youtube.com/t/terms">youtube.com/t/terms</a>, <a className="underline" href="https://policies.google.com/privacy">Google Privacy Policy</a>).</p>
    </LegalPage>
  ),
});
