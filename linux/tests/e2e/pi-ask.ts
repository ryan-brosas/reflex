// For linux/tests/e2e/rail.sh: a real pi dialog that blocks, with no model
// call. /reflexask asks with pi's own select list ("→ Yes" over the other
// choices); the choice goes to $REFLEX_E2E_OUT.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync } from "node:fs";

export default function (pi: ExtensionAPI) {
  pi.registerCommand("reflexask", {
    description: "Ask a question (Reflex e2e)",
    handler: async (_args, ctx) => {
      const choice = await ctx.ui.select("Allow edit to daemon/src/main.ts?", [
        "Yes",
        "Yes, don't ask again this session",
        "No, tell pi what to do",
      ]);
      const out = process.env.REFLEX_E2E_OUT;
      if (out) appendFileSync(out, (choice ?? "(none)") + "\n");
      ctx.ui.notify("picked: " + (choice ?? "(none)"), "info");
    },
  });
}
