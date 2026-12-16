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
  await expect(page.getByRole("heading", { name: "Conversation" })).toBeVisible();
  await page.getByRole("button", { name: "New conversation" }).click();
  await expect(messages(page)).toHaveCount(0);

  // 1. Enquiry -> three cards, assumption and demo labels visible.
  await send(page, "I want to buy near Dubai Hills for AED 1–2 million.");
  await expect(cards(page)).toHaveCount(3, {timeout: 10000});
  await expect(cards(page).first()).toContainText("1BR apartment, park view");
  await expect(cards(page).first()).toContainText("straight-line");
  await expect(cards(page).first()).toContainText("Fictional demo listing");
  await expect(messages(page).last()).toContainText("assumed a 5 km radius");
  await expect(messages(page).last()).toContainText("AED 750,000 below your price limit");
  await expect(messages(page).last()).toContainText("Request viewing");
  await page.getByRole("button", { name: "Preferences", exact: true }).click();
  await expect(page.getByText("(assumed)")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();

  // 2. Follow-up in chat -> only 2-bedroom listings remain.
  await send(page, "2 bedrooms please");
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText("2 bed");

  // 3. Revised budget in the preferences form.
  await page.getByRole("button", { name: "Preferences", exact: true }).click();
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
  for (const agent of ["supervisor", "inventory", "geo", "market", "rank", "consultant"]) {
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
  await expect(cards(customerPage)).toHaveCount(3, {timeout: 10000});

  // Mortgage estimate: numbers come from the API's finance tool and show their assumptions.
  const card = cards(customerPage).first();
  await card.locator(":scope > summary").click();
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
  await expect(cards(page)).toHaveCount(3, {timeout: 10000});

  await send(page, "What is the mortgage procedure?");
  await expect(messages(page).last()).toContainText("pre-approval");
  await expect(messages(page).last()).toContainText("interest rate your lender quoted");
  await expect(cards(page)).toHaveCount(3, {timeout: 10000}); // the shortlist is still there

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
  await expect(cards(customer)).toHaveCount(3, {timeout: 10000});
  await cards(customer).first().locator(":scope > summary").click();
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

test("customer can inspect decisions, replay without another message and see prior workflows", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await loginAs(page, /Demo Customer A/);
  await page.getByRole("button", {name:"New conversation"}).click();
  await page.getByRole("button", {name:/I want to buy near Dubai Hills/}).click();
  await expect(cards(page)).toHaveCount(3, {timeout:10000});
  await expect(page.getByTestId("agent-geo")).toContainText("4 within 5 km");
  await page.getByTestId("agent-market").click();
  await expect(page.getByRole("dialog")).toContainText("price per square foot");
  await page.keyboard.press("Escape");
  await page.getByTestId("agent-rank").click();
  await expect(page.getByRole("progressbar")).toHaveCount(3);
  await page.keyboard.press("Escape");
  let posted = false;
  page.on("request", (r) => { if (r.method() === "POST") posted = true; });
  await page.getByRole("button", {name:"Replay"}).click();
  await expect(page.getByText("Replaying", {exact:true})).toBeVisible();
  await expect(page.locator(".specialists .working")).toHaveCount(3);
  await page.getByRole("button", {name:"Skip"}).click();
  await expect(messages(page)).toHaveCount(2);
  expect(posted).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.emulateMedia({reducedMotion:"reduce"});
  await send(page, "Will prices rise?");
  await expect(page.getByTestId("agent-web")).toContainText("1 source");
  await expect(page.getByTestId("agent-consultant")).toContainText("Analyze market");
  await expect(page.getByTestId("progress")).not.toContainText("Nadia");
  await page.getByRole("button", {name:"View this workflow"}).first().click();
  await expect(page.getByRole("dialog").getByTestId("agent-inventory")).toContainText("4 listings found");
});

test("call demo previews live matches, then saves one complete advisory turn", async ({page}) => {
  await loginAs(page, /Demo Customer A/);
  await page.getByRole("button", {name:"New conversation"}).click();
  await page.getByRole("button", {name:"Voice call"}).click();
  await page.getByRole("button", {name:"Try demo"}).click();
  await expect(page.getByTestId("voice-preview")).toContainText("park view");
  await expect(page.locator(".previewLead")).toContainText("AED 1,250,000");
  await expect(messages(page)).toHaveCount(0);
  await expect(page.getByTestId("agent-finance")).toContainText("5,846", {timeout:10000});
  await expect(page.getByTestId("agent-investment")).toContainText("gross yield");
  await expect(page.getByText("Demo complete")).toBeVisible();
  await expect(messages(page)).toHaveCount(2);
  await expect(cards(page)).toHaveCount(3);
  await page.getByTestId("agent-finance").click();
  await expect(page.getByRole("dialog")).toContainText("Confirm with a lender");
});

test("microphone call handles reordered events, a correction, silence, a follow-up, mute and hang-up", async ({page}) => {
  // Synthetic Web Audio only. Never use a device or a provider connection in CI.
  await page.route("**/voice", route => route.fulfill({json:{enabled:true}}));
  await page.route("**/voice/session", route => route.fulfill({json:{value:"ephemeral"}}));
  await page.route("**/voice/speech", route => route.fulfill({contentType:"application/octet-stream",body:Buffer.alloc(48000 * 12)}));
  await page.route("https://api.openai.com/**", route => route.fulfill({
    status:200, headers:{"access-control-allow-origin":"*", "access-control-allow-headers":"authorization,content-type"}, body:"dummy",
  }));
  await page.addInitScript(() => {
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop = function(when?: number) {
      document.body.dataset.stopped = String(Number(document.body.dataset.stopped ?? 0) + 1);
      return stop.call(this, when);
    };
    let speaking = false;
    let turn = 0;
    let mic: MediaStreamTrack;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {value:async () => {
      const ctx = new AudioContext();
      const sink = ctx.createMediaStreamDestination();
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      tone.connect(gain).connect(sink); tone.start();
      mic = sink.stream.getAudioTracks()[0]!;
      window.addEventListener("talk", () => { speaking = true; gain.gain.value = 0.3; });
      window.addEventListener("quiet", () => { speaking = false; gain.gain.value = 0; });
      return sink.stream;
    }});
    const channel = {
      onopen: () => {}, onmessage: (message: {data:string}) => { void message; }, close: () => {},
      send(data: string) {
        if (JSON.parse(data).type !== "input_audio_buffer.commit") return;
        if (speaking) throw new Error("Committed before silence");
        turn++;
        const item_id = "turn" + turn;
        const complete = {type:"conversation.item.input_audio_transcription.completed", item_id,
          transcript:turn === 1 ? "Buy near Dubai Hills under two million" : "Show me something cheaper"};
        emit({...complete,item_id:"late",transcript:"Buy near Dubai Marina"});
        emit(complete);
        emit({type:"input_audio_buffer.committed",item_id});
        emit(complete);
      },
    };
    function emit(event: unknown) { channel.onmessage({data:JSON.stringify(event)}); }
    window.addEventListener("words", () => emit({type:"conversation.item.input_audio_transcription.delta",
      item_id:"turn" + (turn+1),delta:turn ? "Show me" : "Buy near Dubai Hills under one million"}));
    window.addEventListener("trackcheck", () => document.body.dataset.mic = mic.readyState);
    Object.defineProperty(window, "RTCPeerConnection", {value:class {
      addTrack() {}
      createDataChannel() { return channel; }
      async createOffer() { return {sdp:"dummy"}; }
      async setLocalDescription() {}
      async setRemoteDescription() { channel.onopen(); }
      close() {}
    }});
  });
  const trigger = (name:string) => page.evaluate((n) => window.dispatchEvent(new Event(n)), name);
  const button = (name:string) => page.getByRole("button", {name,exact:true});
  await loginAs(page, /Demo Customer A/);
  await button("New conversation").click();
  await button("Voice call").click();
  await button("Start call").click();
  await expect(page.getByText("Listening",{exact:true})).toBeVisible();
  for (let i=1; i<=2; i++) {
    await trigger("talk");
    await expect(button("Finish turn")).toBeVisible();
    await trigger("words");
    await expect(page.getByTestId("voice-preview")).toBeVisible();
    await expect(messages(page)).toHaveCount((i-1)*2);
    await trigger("quiet");
    await expect(messages(page)).toHaveCount(i*2);
    await expect(button("Skip reply")).toBeVisible();
    if (i === 2) {
      await expect(page.locator("body")).toHaveAttribute("data-stopped", /[1-9]/);
      await button("Skip reply").click();
      await expect(page.getByText("Listening",{exact:true})).toBeVisible();
    }
  }
  await expect(messages(page).first()).toContainText("under two million");
  await expect(cards(page)).toHaveCount(3);
  await trigger("talk");
  await expect(button("Finish turn")).toBeVisible();
  await button("Mute and discard draft").click();
  await trigger("quiet");
  await expect(button("Unmute")).toBeVisible();
  await button("End call").click();
  await trigger("trackcheck");
  await expect(page.locator("body")).toHaveAttribute("data-mic","ended");
  await expect(messages(page)).toHaveCount(4);
});

test("denying microphone permission leaves chat usable and issues no secret", async ({ page }) => {
  let attempts = 0;
  await page.route("**/voice", (route) => route.fulfill({json:{enabled:true}}));
  await page.route("**/voice/session", (route) => { attempts++; return route.abort(); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
      throw new DOMException("Denied", "NotAllowedError");
    }});
  });
  await loginAs(page, /Demo Customer A/);
  await page.getByRole("button", {name:"New conversation"}).click();
  await page.getByRole("button", {name:"Voice call"}).click();
  await page.getByRole("button", {name:"Start call"}).click();
  await expect(page.getByText("Allow microphone access to start a call.")).toBeVisible();
  await page.getByRole("button", {name:"Close call panel"}).click();
  await expect(page.getByLabel("Message")).toBeEditable();
  expect(attempts).toBe(0);
});
