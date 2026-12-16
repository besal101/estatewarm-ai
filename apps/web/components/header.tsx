"use client";

import { useEffect, useState, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ChevronDown, LogOut, X } from "lucide-react";
import { session, type Session } from "../lib/api";

export function Portrait({ index }: { index: number }) {
  return <span aria-hidden="true" className={index >= 9 ? "portrait advisorFace" : "portrait"} style={{ backgroundPosition: `${index % 3 * 50}% ${index >= 9 ? 50 : Math.floor(index / 3) * 50}%` }} />;
}

export function Brand() {
  return <div className="brand"><svg width="35" height="35" viewBox="0 0 36 36" fill="none" aria-hidden="true">
    <path d="M2 14 18 3l16 11v17h-8V17l-8-5.5L10 17v14H2Z" fill="#6454E8"/>
    <path d="m13 19 5-3.5 5 3.5v12H13Z" fill="#30265D"/>
  </svg>EstateSwarm<span>AI</span></div>;
}

export function Topbar({ children }: {children?: ReactNode}) {
  const [user, setUser] = useState<Session | null>(null);
  useEffect(() => setUser(session.get()), []);
  return <header className="topbar"><Brand />{children}
    <div className="account">{!user ? null : user.prov ? <span className="demo" title={"PROV snapshot · " + new Date(user.prov.asOf).toLocaleString()}><i/>PROV · {user.prov.count.toLocaleString("en-US")}</span> : <span className="demo" title="Fictional inventory and demo market data. No external messages."><i/>Demo listings</span>}
      {user && <details><summary aria-label="Account menu"><span>{user.displayName.split(" ").map((word) => word[0]).slice(0,2).join("")}</span><ChevronDown size={15}/></summary>
        <div className="profile"><b>{user.displayName}</b><small>{user.role.toLowerCase()}</small>
          <p>{user.prov ? "PROV inventory as of " + new Date(user.prov.asOf).toLocaleString() + ". Local access only." : "Listings, images and comparables are illustrative. No external messages are sent."}</p>
          <button onClick={() => { session.clear(); window.location.href = "/"; }}><LogOut size={16}/>Log out</button>
        </div></details>}
    </div>
  </header>;
}

export function Header() {
  const path = usePathname();
  return path === "/chat" ? null : <Topbar />;
}

export function Modal({ title, close, children }: {title: string; close: () => void; children: ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog aria-label={title} ref={ref} onCancel={close} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div className="sheet">
      <div className="sheetHead"><h2>{title}</h2><button className="icon" onClick={close} aria-label="Close"><X size={20}/></button></div>
      {children}
    </div>
  </dialog>;
}
