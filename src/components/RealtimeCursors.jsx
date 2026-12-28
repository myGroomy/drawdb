import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { supabase } from "../api/supabase";

const CURSOR_COLORS = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#06b6d4",
  "#ec4899",
  "#14b8a6",
];

const BROADCAST_THROTTLE_MS = 35;
const CURSOR_IDLE_TIMEOUT_MS = 8000;

function getOrCreateIdentity() {
  const storageKey = "drawdb_collab_identity";
  try {
    const saved = sessionStorage.getItem(storageKey);
    if (saved) return JSON.parse(saved);
  } catch {
    // ignore storage errors
  }

  const num = Math.floor(1000 + Math.random() * 9000);
  const identity = {
    id:
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `user-${Date.now()}-${num}`,
    name: `User-${num}`,
    color: CURSOR_COLORS[Math.floor(Math.random() * CURSOR_COLORS.length)],
  };

  try {
    sessionStorage.setItem(storageKey, JSON.stringify(identity));
  } catch {
    // ignore storage errors
  }
  return identity;
}

function describeClickTarget(target) {
  if (!target || typeof target.closest !== "function") return "";
  const labeled = target.closest(
    "button, a, [role='tab'], [role='menuitem'], [title], [aria-label]",
  );
  if (!labeled) return "";
  const raw =
    labeled.getAttribute("aria-label") ||
    labeled.getAttribute("title") ||
    labeled.textContent ||
    "";
  return raw.replace(/\s+/g, " ").trim().slice(0, 28);
}

export default function RealtimeCursors() {
  const { id: diagramId } = useParams();
  const roomId = diagramId || "shared-workspace";
  const identityRef = useRef(null);
  if (!identityRef.current) {
    identityRef.current = getOrCreateIdentity();
  }
  const me = identityRef.current;

  const [cursors, setCursors] = useState({});
  const [clicks, setClicks] = useState([]);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!supabase) return undefined;

    const channel = supabase.channel(`drawdb:room:${roomId}`, {
      config: {
        broadcast: { self: false },
        presence: { key: me.id },
      },
    });

    channel.on("presence", { event: "sync" }, () => {
      const state = channel.presenceState();
      const users = [];
      Object.values(state).forEach((entries) => {
        if (Array.isArray(entries) && entries[0]) {
          users.push(entries[0]);
        }
      });
      setOnlineUsers(users);
    });

    channel.on("broadcast", { event: "cursor" }, ({ payload }) => {
      if (!payload || payload.id === me.id) return;
      setCursors((prev) => ({
        ...prev,
        [payload.id]: {
          ...payload,
          updatedAt: Date.now(),
        },
      }));
    });

    channel.on("broadcast", { event: "click" }, ({ payload }) => {
      if (!payload || payload.id === me.id) return;
      const rippleId = `${payload.id}-${Date.now()}-${Math.random()}`;
      setClicks((prev) => [...prev.slice(-10), { ...payload, rippleId }]);
      setTimeout(() => {
        setClicks((prev) => prev.filter((c) => c.rippleId !== rippleId));
      }, 950);
    });

    channel.subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        setConnected(true);
        await channel.track({
          id: me.id,
          name: me.name,
          color: me.color,
          joinedAt: Date.now(),
        });
      } else {
        setConnected(false);
      }
    });

    let lastSent = 0;
    const handlePointerMove = (e) => {
      const now = Date.now();
      if (now - lastSent < BROADCAST_THROTTLE_MS) return;
      lastSent = now;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      channel.send({
        type: "broadcast",
        event: "cursor",
        payload: {
          id: me.id,
          name: me.name,
          color: me.color,
          rx: e.clientX / w,
          ry: e.clientY / h,
        },
      });
    };

    const handlePointerDown = (e) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      channel.send({
        type: "broadcast",
        event: "click",
        payload: {
          id: me.id,
          name: me.name,
          color: me.color,
          rx: e.clientX / w,
          ry: e.clientY / h,
          label: describeClickTarget(e.target),
        },
      });
    };

    window.addEventListener("pointermove", handlePointerMove, {
      passive: true,
    });
    window.addEventListener("pointerdown", handlePointerDown, {
      passive: true,
    });

    const pruneInterval = setInterval(() => {
      const cutoff = Date.now() - CURSOR_IDLE_TIMEOUT_MS;
      setCursors((prev) => {
        let changed = false;
        const next = {};
        for (const [key, val] of Object.entries(prev)) {
          if (val.updatedAt >= cutoff) next[key] = val;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, 2000);

    return () => {
      clearInterval(pruneInterval);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerDown);
      supabase.removeChannel(channel);
    };
  }, [roomId, me]);

  if (!supabase) return null;

  const otherUsers = onlineUsers.filter((u) => u.id !== me.id);

  return (
    <>
      {/* Live presence badge */}
      <div className="fixed bottom-3 right-3 z-[9998] flex items-center gap-1.5 rounded-full border border-zinc-300/80 dark:border-zinc-700 bg-white/90 dark:bg-zinc-900/90 backdrop-blur px-2.5 py-1 text-[11px] shadow-sm pointer-events-none select-none">
        <span
          className={`inline-block w-2 h-2 rounded-full ${
            connected ? "bg-emerald-500" : "bg-amber-500"
          }`}
        />
        <span className="font-medium text-zinc-700 dark:text-zinc-200">
          {connected
            ? `Live · ${onlineUsers.length || 1} online`
            : "Connecting..."}
        </span>
        {otherUsers.length > 0 && (
          <div className="flex items-center -space-x-1 ms-1">
            {otherUsers.slice(0, 5).map((u) => (
              <span
                key={u.id}
                className="inline-block w-3 h-3 rounded-full ring-1 ring-white dark:ring-zinc-900"
                style={{ backgroundColor: u.color }}
                title={u.name}
              />
            ))}
          </div>
        )}
      </div>

      {/* Remote click ripples */}
      <div className="fixed inset-0 pointer-events-none z-[9997] overflow-hidden">
        {clicks.map((click) => (
          <div
            key={click.rippleId}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${click.rx * 100}%`,
              top: `${click.ry * 100}%`,
            }}
          >
            <div
              className="w-7 h-7 rounded-full border-2 cursor-click-ripple"
              style={{ borderColor: click.color }}
            />
            {click.label && (
              <div
                className="mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-white whitespace-nowrap shadow-sm"
                style={{ backgroundColor: click.color }}
              >
                {click.name}: {click.label}
              </div>
            )}
          </div>
        ))}

        {/* Remote mouse cursors */}
        {Object.values(cursors).map((cursor) => (
          <div
            key={cursor.id}
            className="absolute transition-[left,top] duration-75 ease-out will-change-[left,top]"
            style={{
              left: `${cursor.rx * 100}%`,
              top: `${cursor.ry * 100}%`,
            }}
          >
            <svg
              width="18"
              height="20"
              viewBox="0 0 18 20"
              fill="none"
              className="drop-shadow-sm"
            >
              <path
                d="M1.5 1.5L16 9.5L9.2 11.2L6.8 18L1.5 1.5Z"
                fill={cursor.color}
                stroke="#ffffff"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            <div
              className="ms-3 -mt-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium text-white whitespace-nowrap shadow-sm"
              style={{ backgroundColor: cursor.color }}
            >
              {cursor.name}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
