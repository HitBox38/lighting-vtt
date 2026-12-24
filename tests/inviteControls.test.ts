import { expect, test } from "bun:test";
import { ConvexError } from "convex/values";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActiveInviteLink } from "../src/components/organisms/PlayersSheet/components/InviteLinkSection/components/ActiveInviteLink";
import { GenerateInvitePrompt } from "../src/components/organisms/PlayersSheet/components/InviteLinkSection/components/GenerateInvitePrompt";
import { getActionErrorMessage } from "../src/components/organisms/PlayersSheet/helpers";
import { TooltipProvider } from "../src/components/ui/tooltip";

const noop = () => {};
const activeLink = (isPending: boolean) => renderToStaticMarkup(createElement(TooltipProvider, null,
  createElement(ActiveInviteLink, { inviteUrl: "https://example.com/join/code", copied: false, isPending, onCopy: noop, onReset: noop, onTurnOff: noop })));
const prompt = (isPending: boolean) => renderToStaticMarkup(createElement(GenerateInvitePrompt, { isPending, onGenerate: noop }));
const disabledButtons = (html: string) => html.match(/<button[^>]* disabled=""/g)?.length ?? 0;

test("an active invite link can be reset or turned off and says who it affects", () => {
  const html = activeLink(false);
  expect(html).toContain('aria-label="Reset invite link"');
  expect(html).toContain("Turn off invites");
  expect(html).toContain("Players who already joined stay");
  expect(disabledButtons(html)).toBe(0);
});

test("a scene without a link says invites are off and offers to create one", () => {
  const html = prompt(false);
  expect(html).toContain("Invites are off");
  expect(html).toContain("Generate Invite Link");
  expect(disabledButtons(html)).toBe(0);
});

test("invite controls are disabled while a change is in flight", () => {
  expect(disabledButtons(activeLink(true))).toBe(3);
  expect(disabledButtons(prompt(true))).toBe(1);
});

test("player management errors show written messages and hide server noise", () => {
  expect(getActionErrorMessage(new ConvexError("That player was already removed."), "Try again.")).toBe("That player was already removed.");
  expect(getActionErrorMessage(new Error("[CONVEX M(players:removePlayer)] Server Error"), "Try again.")).toBe("Try again.");
  expect(getActionErrorMessage(new ConvexError({ kind: "Other" }), "Try again.")).toBe("Try again.");
  expect(getActionErrorMessage(new ConvexError({ kind: "RateLimited", message: "Try again in 5 seconds." }), "Try again.")).toBe("Try again in 5 seconds.");
});
