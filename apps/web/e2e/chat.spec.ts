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

// M5: viewing request -> broker approval -> customer confirmation, mortgage estimate and takeover notice.
test("viewing flow, mortgage estimate and broker takeover", async ({ browser }) => {
  const customerPage = await (await browser.newContext()).newPage();
  const brokerPage = await (await browser.newContext()).newPage();

  await loginAs(customerPage, /Demo Customer A/);
  await customerPage.getByRole("button", { name: "New conversation" }).click();
  await send(customerPage, "I want to buy near Dubai Hills for AED 1–2 million.");
  await expect(cards(customerPage)).toHaveCount(3);

  // Mortgage estimate: numbers come from the API's finance tool and show their assumptions.
  const card = cards(customerPage).first();
  await card.getByText("Mortgage estimate").click();
  await card.getByLabel(/Interest rate/).fill("5");
  await card.getByRole("button", { name: "Calculate" }).click();
  await expect(card.getByTestId("mortgage-result")).toContainText("per month");
  await expect(card.getByTestId("mortgage-result")).toContainText("not financial or legal advice");

  await card.getByRole("button", { name: "Request viewing" }).click();
  await expect(card).toContainText("Waiting for a broker to approve");

  // The broker sees the approval and offers times.
  await loginAs(brokerPage, /Demo Broker A/);
  await expect(brokerPage.getByTestId("approval-queue")).toBeVisible();
  await brokerPage.getByTestId("opportunity-row").first().getByRole("link").click();
  await brokerPage.getByRole("button", { name: "Approve and offer times" }).click();
  await expect(brokerPage.getByTestId("viewings")).toContainText("PROPOSED");

  // The customer picks a time (the page checks for news every few seconds).
  await expect(card.getByText("Pick a time:")).toBeVisible({ timeout: 15_000 });
  await card.getByRole("button", { name: /\d/ }).first().click();
  await expect(customerPage.getByTestId("viewing-confirmed")).toBeVisible();

  // Takeover: the customer is told, and the broker's message arrives.
  await brokerPage.reload();
  await brokerPage.getByRole("button", { name: "Take over" }).click();
  await brokerPage.getByLabel("Message to customer").fill("Hello, this is your broker.");
  await brokerPage.getByRole("button", { name: "Send", exact: true }).click();
  await expect(customerPage.getByTestId("broker-notice")).toBeVisible({ timeout: 15_000 });
  await expect(messages(customerPage).last()).toContainText("this is your broker");
});

// M5: questions typed into the chat get an answer written by code, and the listing cards stay.
test("mortgage question and price objection in the chat", async ({ page }) => {
  await loginAs(page, /Demo Customer A/);
  await page.getByRole("button", { name: "New conversation" }).click();
  await send(page, "I want to buy near Dubai Hills for AED 1–2 million.");
  await expect(cards(page)).toHaveCount(3);

  await send(page, "What is the mortgage procedure?");
  await expect(messages(page).last()).toContainText("pre-approval");
  await expect(messages(page).last()).toContainText("interest rate your lender quoted");
  await expect(cards(page)).toHaveCount(3); // the shortlist is still there

  await send(page, "That is too expensive");
  await expect(messages(page).last()).toContainText("lowest-priced options");
  await expect(cards(page).first()).toContainText("AED 1,050,000"); // cheapest first, within the same budget
});

// M6: negotiation -> offer approval by a second person -> documents -> verified closing, through the screens.
test("offer, second-person approval, documents and verified closing", async ({ browser }) => {
  const page = async () => (await (await browser.newContext()).newPage());
  const [customer, broker, manager] = [await page(), await page(), await page()];

  // Customer asks to view a listing; the broker offers times; the customer picks one.
  await loginAs(customer, /Demo Customer A/);
  await customer.getByRole("button", { name: "New conversation" }).click();
  await send(customer, "I want to buy near Dubai Hills for AED 1–2 million.");
  await expect(cards(customer)).toHaveCount(3);
  await cards(customer).first().getByRole("button", { name: "Request viewing" }).click();
  await loginAs(broker, /Demo Broker A/);
  await broker.getByTestId("opportunity-row").first().getByRole("link").click();
  await broker.getByRole("button", { name: "Approve and offer times" }).click();
  await expect(cards(customer).first().getByText("Pick a time:")).toBeVisible({ timeout: 15_000 });
  await cards(customer).first().getByRole("button", { name: /\d/ }).first().click();
  await expect(customer.getByTestId("viewing-confirmed")).toBeVisible();

  // The broker marks it viewed and drafts an offer.
  await broker.reload();
  await broker.getByRole("button", { name: "Mark as viewed" }).click();
  await expect(broker.getByTestId("deal-panel")).toContainText("VIEWED");
  await broker.getByLabel("Listing").selectOption({ index: 1 });
  await broker.getByLabel("Offer amount (AED)").fill("1200000");
  await broker.getByRole("button", { name: "Draft offer" }).click();
  await expect(broker.getByTestId("offer")).toContainText("DRAFT");
  await broker.getByRole("button", { name: "Request approval" }).click();
  await expect(broker.getByTestId("offer")).toContainText("PENDING_APPROVAL");

  // Someone else (the manager) approves exactly this offer.
  await loginAs(manager, /Demo Manager A/);
  await expect(manager.getByTestId("approval-queue")).toBeVisible();
  await manager.getByTestId("opportunity-row").first().getByRole("link").click();
  await expect(manager.getByTestId("approval")).toContainText("AED 1,200,000");
  await manager.getByRole("button", { name: "Approve this offer" }).click();

  // The broker records the submission and the seller's answer, then works through the documents.
  await broker.reload();
  await broker.getByRole("button", { name: /I submitted this offer/ }).click();
  await broker.getByRole("button", { name: "Seller accepted" }).click();
  await broker.getByRole("button", { name: "Start documentation" }).click();
  const docs = broker.getByTestId("documents");
  await expect(docs).toContainText("BUYER_ID");
  // One document at a time: act, then wait for that document to show the new status.
  for (const code of ["BUYER_ID", "PROOF_OF_FUNDS", "SIGNED_SALE_AGREEMENT", "TRANSFER_FEES_PAID"]) {
    const row = docs.getByRole("listitem").filter({ hasText: code });
    await row.getByRole("button", { name: "Mark received" }).click();
    await expect(row).toContainText("RECEIVED");
    await row.getByRole("button", { name: "Mark verified" }).click();
    await expect(row).toContainText("VERIFIED");
  }
  await broker.getByRole("button", { name: /move to transfer/ }).click();

  // Closing needs evidence the (mock) registry confirms.
  await broker.getByLabel("Transfer evidence reference").fill("not a real reference");
  await broker.getByRole("button", { name: "Verify transfer and close" }).click();
  await expect(broker.getByTestId("deal-panel")).toContainText("TRANSFER_PENDING");
  await broker.getByLabel("Transfer evidence reference").fill("MOCK-TITLE-111222");
  await broker.getByRole("button", { name: "Verify transfer and close" }).click();
  await expect(broker.getByTestId("deal-panel")).toContainText("CLOSED_WON");
});
