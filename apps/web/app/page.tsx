"use client";

import { useState } from "react";
import { api, session, type Session } from "../lib/api";

// Development login: pick one of the fictional seeded users. Real login (OIDC) comes before the pilot.
const USERS = [
  { email: "customer-a@example.test", label: "Demo Customer A (buyer, brokerage A)" },
  { email: "broker-a@example.test", label: "Demo Broker A (brokerage A)" },
  { email: "manager-a@example.test", label: "Demo Manager A (brokerage A)" },
  { email: "broker-b@example.test", label: "Demo Broker B (brokerage B)" },
];

export default function LoginPage() {
  const [error, setError] = useState("");

  async function login(email: string) {
    try {
      const s = await api<Session>("/v1/dev/login", { method: "POST", body: { email } });
      session.set(s);
      window.location.href = s.role === "CUSTOMER" ? "/chat" : "/broker";
    } catch {
      setError("Login failed. Is the API running and the database seeded?");
    }
  }

  return (
    <div className="panel" style={{ maxWidth: 420, margin: "40px auto" }}>
      <h1>Log in (demo)</h1>
      <p className="muted">Choose a fictional user.</p>
      {USERS.map((u) => (
        <p key={u.email}>
          <button onClick={() => login(u.email)}>{u.label}</button>
        </p>
      ))}
      {error && <p className="FAILED">{error}</p>}
    </div>
  );
}
