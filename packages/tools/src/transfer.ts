// "Verify completion from trusted source" (docs/security.md). The real source is the land registry or
// the developer's escrow system; no agreement or API exists yet, so only a mock is provided.
export interface TransferVerification {
  verified: boolean;
  source: string;
}

export interface TransferVerifier {
  verify(evidenceRef: string): Promise<TransferVerification>;
}

// FICTIONAL: only references shaped like MOCK-TITLE-123456 count as verified.
export const mockTransferVerifier: TransferVerifier = {
  async verify(ref) {
    return { verified: /^MOCK-TITLE-\d{6}$/.test(ref), source: "mock-registry" };
  },
};
