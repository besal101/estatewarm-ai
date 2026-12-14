import { expect, test, type Page } from "@playwright/test";

// M3 acceptance: enquiry, follow-up and revised budget work end to end;
// reloading (reconnecting) does not duplicate messages.

async function loginAs(page: Page, name: RegExp) {
  await page.goto("/");
  await page.getByRole("button", { name }).click();
}

async function send(page: Page, text: string) {
  await page.getByLabel("Message").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

const cards = (page: Page) => page.getByTestId("listing-card");
const messages = (page: Page) => page.getByTestId("message");

test("customer: enquiry, follow-up, revised budget, reload", async ({ page }) => {
  await loginAs(page, /Demo Customer A/);
  await expect(page.getByRole("heading", { name: "Find a property" })).toBeVisible();
  await page.getByRole("button", { name: "New conversation" }).click();
  await expect(messages(page)).toHaveCount(0);

  // 1. Enquiry -> three cards, assumption and demo labels visible.
  await send(page, "I want to buy near Dubai Hills for AED 1–2 million.");
  await expect(cards(page)).toHaveCount(3);
  await expect(cards(page).first()).toContainText("1BR apartment, park view");
  await expect(cards(page).first()).toContainText("straight-line");
  await expect(cards(page).first()).toContainText("Fictional demo listing");
  await expect(messages(page).last()).toContainText("assumed a 5 km radius");
  await expect(page.getByText("(assumed)")).toBeVisible();

  // 2. Follow-up in chat -> only 2-bedroom listings remain.
  await send(page, "2 bedrooms please");
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText("2 bed");

  // 3. Revised budget in the preferences form.
  await page.getByLabel("Max budget (AED)").fill("1950000");
  await page.getByRole("button", { name: "Update preferences" }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toContainText("2BR apartment, near mall");
  await expect(messages(page)).toHaveCount(6);
  await expect(messages(page).nth(4)).toHaveText("Updated preferences: max budget AED 1,950,000");

  // 4. Reload = reconnect: same 6 messages, nothing duplicated.
  await page.reload();
  await expect(cards(page)).toHaveCount(1);
  await expect(messages(page)).toHaveCount(6);
});

test("broker: sees the pipeline and agent traces", async ({ page }) => {
  await loginAs(page, /Demo Broker A/);
  await expect(page.getByRole("heading", { name: "Pipeline" })).toBeVisible();
  await page.getByTestId("opportunity-row").first().getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Runs (agent traces)" })).toBeVisible();
  const trace = page.getByTestId("run-trace").first();
  await expect(trace).toContainText("COMPLETED");
  for (const agent of ["supervisor", "inventory", "geo", "market", "consultant"]) {
    await expect(trace.getByRole("cell", { name: agent, exact: true })).toBeVisible();
  }
});

test("broker of another brokerage does not see brokerage A's customers", async ({ page }) => {
  await loginAs(page, /Demo Broker B/);
  await expect(page.getByRole("heading", { name: "Pipeline" })).toBeVisible();
  await expect(page.getByText("Demo Customer A")).toHaveCount(0);
});
