import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/layout/LegalPage";

export const Route = createFileRoute("/terms")({
  head: () => ({ meta: [{ title: "Terms of Service — Inverk Clips" }, { name: "description", content: "Terms of use of Inverk Clips." }] }),
  component: () => (
    <LegalPage title="Terms of Service" updated="30 November 2026">
      <p>Inverk Clips is a private tool used by its owner to publish short clips to channels the owner controls. By connecting a YouTube channel you agree to the YouTube Terms of Service (<a className="underline" href="https://www.youtube.com/t/terms">youtube.com/t/terms</a>).</p>
      <p>The owner is responsible for having the rights to publish the clips and for compliance with platform rules. The service is provided as is, without warranties. Access can be revoked at any time by disconnecting the channel or at myaccount.google.com/permissions.</p>
      <p>Contact: reach@inverk.tech</p>
    </LegalPage>
  ),
});
