import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CatalogBoundary } from "../src/components/molecules/CatalogBoundary/CatalogBoundary";

const render = (failed: boolean, message?: string) => {
  const boundary = new CatalogBoundary({ children: createElement("ul", null, "Effects"), message });
  if (failed) boundary.state = { ...boundary.state, ...CatalogBoundary.getDerivedStateFromError() };
  return renderToStaticMarkup(boundary.render());
};

test("the catalog boundary shows its children until a query fails", () => {
  expect(render(false)).toBe("<ul>Effects</ul>");
});

test("a failed catalog query is announced with a retry action", () => {
  const html = render(true, "Your effects could not be loaded.");
  expect(html).toContain('role="alert"');
  expect(html).toContain("Your effects could not be loaded.");
  expect(html).toMatch(/<button[^>]*>Retry<\/button>/);
  expect(render(true)).toContain("Built-in tools still work.");
});
