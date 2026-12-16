"use client";

import { ArrowUpRight } from "lucide-react";
import { Portrait } from "../components/header";
import { useEffect, useState } from "react";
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

  const [workspace,setWorkspace] = useState<Session["prov"]>();
  useEffect(() => {
    void api<Session["prov"]>("/v1/dev/workspace").then(setWorkspace).catch(() => {});
  },[]);

  async function login(email?: string) {
    try {
      const s = await api<Session>(email ? "/v1/dev/login" : "/v1/dev/workspace", {method:"POST",body:email ? {email} : {}});
      session.set(s);
      window.location.href = s.role === "CUSTOMER" ? "/chat" : "/broker";
    } catch {
      setError("Login failed. Is the API running and the database seeded?");
    }
  }

  return (
    <div className="login panel">
      <div className="loginArt"><div className="faces">{[2,3,1,4,5].map((index) => <Portrait key={index} index={index}/>)}</div></div>
      <h1>Meet your property team</h1>
      {workspace?.count ? <>
        <p>{workspace.count.toLocaleString("en-US")} PROV listings · Updated {new Date(workspace.asOf).toLocaleString("en-GB",{timeZone:"Asia/Dubai",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})} Dubai time</p>
        <button onClick={() => void login()}>Search PROV listings<ArrowUpRight size={18}/></button>
        <h4>Fictional demo accounts</h4>
      </> : <p>Choose a demo account to explore the workspace. All properties and images are illustrative.</p>}
      {USERS.map((u) => (
        <button key={u.email} onClick={() => void login(u.email)}>{u.label}<ArrowUpRight size={18}/></button>
      ))}
      {error && <p className="FAILED">{error}</p>}
    </div>
  );
}
