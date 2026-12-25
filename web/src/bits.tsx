import { useEffect, useRef, type ReactNode } from "react";

export function Logo() {
  return <span className="logo" aria-label="Nodd">nod<span aria-hidden="true">d</span></span>;
}

export function Lock() {
  return (
    <svg className="lock" viewBox="0 0 16 18" aria-hidden="true">
      <path d="M4 8V5a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <rect x="1.5" y="7.5" width="13" height="9.5" rx="1.5" fill="currentColor" />
    </svg>
  );
}

export const OnlyYou = () => <p className="only-you"><Lock /> Only you see this</p>;

/** Everyone in the group is a coloured counter with two eyes. Awake means they've answered. */
export function Face({ colour, awake = true, gone = false }: { colour: number; awake?: boolean; gone?: boolean }) {
  return (
    <span className={`face c${colour} ${awake ? "" : "asleep"} ${gone ? "gone" : ""}`} aria-hidden="true"><i /><i /></span>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current!.open) ref.current!.showModal();
  }, []);
  return (
    <dialog ref={ref} className="sheet" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current!.close()}>
      <div className="sheet-body">
        <h2>{title}</h2>
        {children}
        <button className="plain" onClick={() => ref.current!.close()}>Close</button>
      </div>
    </dialog>
  );
}
