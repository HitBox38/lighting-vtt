import { Plus } from "lucide-react";
import { LandingAction } from "./LandingAction";
import { PublicFooter } from "@/components/organisms/PublicFooter/PublicFooter";

const faqs = [
  [
    "How do I show the map on my TV?",
    "Connect your TV as a second display and extend your desktop. Open Player View in your scene and move that window onto the TV. Keep your editor open on your own screen.",
  ],
  [
    "Do my players need accounts?",
    "No. At the table, everyone can share the TV. Remote players can use an invite link in their browser and enter their name and character name. Keep your DM session open while they play.",
  ],
  [
    "Can I use a map I already have?",
    "Yes. Choose a PNG, JPEG or WebP you own or have permission to use. You can try lighting it here without signing in. You’ll need an account to upload the map and save the scene. The temple shown here is an example.",
  ],
  [
    "Do lights stop at walls?",
    "The opening illustration has custom shadows. On your own map, light passes through drawn walls. Aim a spotlight to light part of a room, or place a mirror to redirect a beam.",
  ],
  [
    "Can I prepare the encounter in advance?",
    "Yes. Set up lights, effects and tokens before the party arrives. Save lighting presets for different moments in the encounter and switch between them during play.",
  ],
];

export function LandingStory({ hasMap }: { hasMap: boolean }) {
  return (
    <>
      <section className="table-wrap table-faq" id="faq" aria-labelledby="faq-title">
        <h2 className="table-title" id="faq-title">Before <em>game night.</em></h2>
        <div>
          {faqs.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}<Plus size={19} aria-hidden="true" /></summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
      <section className="table-closing" aria-labelledby="closing-title">
        <div className="table-campfire"><img src="/lightling.svg" alt="" width={56} height={56} /></div>
        <h2 className="table-title" id="closing-title">Gather your <em>party.</em></h2>
        <LandingAction placement="closing" hasMap={hasMap} />
      </section>
    </>
  );
}

export function LandingFooter() {
  return (
    <>
      <PublicFooter className="table-wrap" />
      <div className="table-wrap table-credit">
        Adapted from <a href="https://dysonlogos.blog/2016/07/18/release-the-kraken-the-temple-complex-ruins/" target="_blank" rel="noreferrer">
          The Temple Complex Ruins by Dyson Logos
        </a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>
      </div>
    </>
  );
}
