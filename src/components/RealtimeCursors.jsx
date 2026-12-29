import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useParams } from "react-router-dom";
import { Tooltip } from "@douyinfe/semi-ui";
import { patch, SHARE_FILENAME } from "../api/gists";
import { supabase } from "../api/supabase";

const ANONYMOUS_ANIMALS = [
  { name: "Fox", emoji: "🦊", color: "#ea580c" },
  { name: "Otter", emoji: "🦦", color: "#0284c7" },
  { name: "Panda", emoji: "🐼", color: "#4f46e5" },
  { name: "Koala", emoji: "🐨", color: "#0d9488" },
  { name: "Penguin", emoji: "🐧", color: "#2563eb" },
  { name: "Tiger", emoji: "🐯", color: "#d97706" },
  { name: "Owl", emoji: "🦉", color: "#7c3aed" },
  { name: "Dolphin", emoji: "🐬", color: "#0891b2" },
  { name: "Rabbit", emoji: "🐰", color: "#db2777" },
  { name: "Wolf", emoji: "🐺", color: "#475569" },
];

const BROADCAST_THROTTLE_MS = 35;
const CURSOR_IDLE_TIMEOUT_MS = 8000;

function getOrCreateIdentity() {
  const storageKey = "drawdb_collab_identity";
  let savedName = "";
  try {
    savedName = (localStorage.getItem("drawdb_user_name") || "").trim();
    const saved = sessionStorage.getItem(storageKey);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed?.emoji && parsed?.color) {
        return savedName ? { ...parsed, name: savedName } : parsed;
      }
    }
  } catch {
    // ignore storage errors
  }

  const animal =
    ANONYMOUS_ANIMALS[Math.floor(Math.random() * ANONYMOUS_ANIMALS.length)];
  const identity = {
    id:
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `user-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    name: savedName || `Anonymous ${animal.name}`,
    emoji: savedName ? "" : animal.emoji,
    color: animal.color,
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

function avatarLabel(user) {
  if (user.emoji) return user.emoji;
  return String(user.name || "?")
    .trim()
    .charAt(0)
    .toUpperCase();
}

function getDiagramSvg() {
  return typeof document !== "undefined"
    ? document.getElementById("diagram")
    : null;
}

function screenToWorld(clientX, clientY, target) {
  const svg = getDiagramSvg();
  if (!svg || !svg.contains(target)) return null;
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const world = pt.matrixTransform(ctm.inverse());
  return { wx: world.x, wy: world.y };
}

function projectToLocalStyle(point) {
  if (typeof point.wx === "number" && typeof point.wy === "number") {
    const svg = getDiagramSvg();
    const ctm = svg?.getScreenCTM();
    if (svg && ctm) {
      const pt = svg.createSVGPoint();
      pt.x = point.wx;
      pt.y = point.wy;
      const screen = pt.matrixTransform(ctm);
      return { left: `${screen.x}px`, top: `${screen.y}px` };
    }
  }
  return { left: `${point.rx * 100}%`, top: `${point.ry * 100}%` };
}

export default function RealtimeCursors({
  roomId: propRoomId,
  syncPayload,
  onRemoteDiagramSync,
}) {
  const { id: diagramId } = useParams();
  const isSharedRoom = Boolean(propRoomId);
  const roomId = propRoomId || diagramId || "shared-workspace";
  const channelRef = useRef(null);
  const lastSyncHashRef = useRef("");
  const syncTimerRef = useRef(null);
  const syncPayloadRef = useRef(syncPayload);
  syncPayloadRef.current = syncPayload;
  const onRemoteRef = useRef(onRemoteDiagramSync);
  onRemoteRef.current = onRemoteDiagramSync;
  const identityRef = useRef(null);
  if (!identityRef.current) {
    identityRef.current = getOrCreateIdentity();
  }
  const me = identityRef.current;

  const [cursors, setCursors] = useState({});
  const [clicks, setClicks] = useState([]);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [headerSlot, setHeaderSlot] = useState(null);
  const [showCursors, setShowCursors] = useState(() => {
    try {
      return localStorage.getItem("drawdb_show_cursors") !== "false";
    } catch {
      return true;
    }
  });

  const toggleCursors = () => {
    setShowCursors((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("drawdb_show_cursors", String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    setHeaderSlot(document.getElementById("collab-presence-slot"));
  }, []);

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

    channel.on("broadcast", { event: "diagram-sync" }, ({ payload }) => {
      if (!payload || payload.senderId === me.id) return;
      const hash = JSON.stringify({
        database: payload.database,
        tables: payload.tables,
        relationships: payload.relationships,
        nonDdlStatements: payload.nonDdlStatements,
        sqlSheets: payload.sqlSheets,
      });
      if (hash === lastSyncHashRef.current) return;
      lastSyncHashRef.current = hash;
      onRemoteRef.current?.(payload);
    });

    channel.on("broadcast", { event: "sync-request" }, ({ payload }) => {
      if (!payload || payload.senderId === me.id) return;
      const cur = syncPayloadRef.current;
      if (!cur || !Array.isArray(cur.tables) || cur.tables.length === 0) return;
      channel.send({
        type: "broadcast",
        event: "diagram-sync",
        payload: {
          database: cur.database,
          tables: cur.tables,
          relationships: cur.relationships,
          nonDdlStatements: cur.nonDdlStatements ?? [],
          ...(Array.isArray(cur.sqlSheets) &&
            cur.sqlSheets.length > 0 && { sqlSheets: cur.sqlSheets }),
          senderId: me.id,
        },
      });
    });

    channel.on("broadcast", { event: "code-edit" }, ({ payload }) => {
      if (!payload || payload.id === me.id) return;
      window.dispatchEvent(
        new CustomEvent("drawdb:remote-code-edit", { detail: payload }),
      );
    });

    channel.on("broadcast", { event: "code-selection" }, ({ payload }) => {
      if (!payload || payload.id === me.id) return;
      window.dispatchEvent(
        new CustomEvent("drawdb:remote-code-selection", { detail: payload }),
      );
    });

    channel.on("broadcast", { event: "sheet-edit" }, ({ payload }) => {
      if (!payload || payload.id === me.id) return;
      window.dispatchEvent(
        new CustomEvent("drawdb:remote-sheet-edit", { detail: payload }),
      );
    });

    channel.on("broadcast", { event: "sheet-meta" }, ({ payload }) => {
      if (!payload || payload.id === me.id) return;
      window.dispatchEvent(
        new CustomEvent("drawdb:remote-sheet-meta", { detail: payload }),
      );
    });

    channelRef.current = channel;

    channel.subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        await channel.track({
          id: me.id,
          name: me.name,
          emoji: me.emoji,
          color: me.color,
          joinedAt: Date.now(),
        });
        channel.send({
          type: "broadcast",
          event: "sync-request",
          payload: { senderId: me.id },
        });
      }
    });

    let lastSent = 0;
    const handlePointerMove = (e) => {
      const now = Date.now();
      if (now - lastSent < BROADCAST_THROTTLE_MS) return;
      lastSent = now;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      const world = screenToWorld(e.clientX, e.clientY, e.target);
      channel.send({
        type: "broadcast",
        event: "cursor",
        payload: {
          id: me.id,
          name: me.name,
          emoji: me.emoji,
          color: me.color,
          rx: e.clientX / w,
          ry: e.clientY / h,
          ...(world || {}),
        },
      });
    };

    const handlePointerDown = (e) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      const world = screenToWorld(e.clientX, e.clientY, e.target);
      channel.send({
        type: "broadcast",
        event: "click",
        payload: {
          id: me.id,
          name: me.name,
          emoji: me.emoji,
          color: me.color,
          rx: e.clientX / w,
          ry: e.clientY / h,
          ...(world || {}),
          label: describeClickTarget(e.target),
        },
      });
    };

    const handleLocalCodeEdit = (e) => {
      const text = e.detail?.text;
      if (typeof text !== "string") return;
      channel.send({
        type: "broadcast",
        event: "code-edit",
        payload: {
          id: me.id,
          name: me.name,
          emoji: me.emoji,
          color: me.color,
          text,
        },
      });
    };

    const handleLocalCodeSelection = (e) => {
      if (!e.detail?.selection) return;
      channel.send({
        type: "broadcast",
        event: "code-selection",
        payload: {
          id: me.id,
          name: me.name,
          emoji: me.emoji,
          color: me.color,
          sheetId: e.detail.sheetId,
          selection: e.detail.selection,
        },
      });
    };

    const handleLocalSheetEdit = (e) => {
      if (!e.detail?.sheetId || typeof e.detail.content !== "string") return;
      channel.send({
        type: "broadcast",
        event: "sheet-edit",
        payload: {
          id: me.id,
          name: me.name,
          emoji: me.emoji,
          color: me.color,
          sheetId: e.detail.sheetId,
          content: e.detail.content,
        },
      });
    };

    const handleLocalSheetMeta = (e) => {
      if (!Array.isArray(e.detail?.sheets)) return;
      channel.send({
        type: "broadcast",
        event: "sheet-meta",
        payload: {
          id: me.id,
          sheets: e.detail.sheets,
        },
      });
    };

    window.addEventListener("pointermove", handlePointerMove, {
      passive: true,
    });
    window.addEventListener("pointerdown", handlePointerDown, {
      passive: true,
    });
    window.addEventListener("drawdb:code-edit", handleLocalCodeEdit);
    window.addEventListener("drawdb:code-selection", handleLocalCodeSelection);
    window.addEventListener("drawdb:sheet-edit", handleLocalSheetEdit);
    window.addEventListener("drawdb:sheet-meta", handleLocalSheetMeta);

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
      clearTimeout(syncTimerRef.current);
      channelRef.current = null;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("drawdb:code-edit", handleLocalCodeEdit);
      window.removeEventListener(
        "drawdb:code-selection",
        handleLocalCodeSelection,
      );
      window.removeEventListener("drawdb:sheet-edit", handleLocalSheetEdit);
      window.removeEventListener("drawdb:sheet-meta", handleLocalSheetMeta);
      supabase.removeChannel(channel);
    };
  }, [roomId, me]);

  useEffect(() => {
    if (!supabase || !isSharedRoom || !syncPayload) return undefined;
    const contentObj = {
      database: syncPayload.database,
      tables: syncPayload.tables,
      relationships: syncPayload.relationships,
      nonDdlStatements: syncPayload.nonDdlStatements ?? [],
      ...(Array.isArray(syncPayload.sqlSheets) &&
        syncPayload.sqlSheets.length > 0 && {
          sqlSheets: syncPayload.sqlSheets,
        }),
    };
    const hash = JSON.stringify(contentObj);
    if (!lastSyncHashRef.current) {
      lastSyncHashRef.current = hash;
      if (Array.isArray(contentObj.tables) && contentObj.tables.length > 0) {
        channelRef.current?.send({
          type: "broadcast",
          event: "diagram-sync",
          payload: { ...contentObj, senderId: me.id },
        });
      }
      return undefined;
    }
    if (hash === lastSyncHashRef.current) return undefined;

    clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      lastSyncHashRef.current = hash;
      channelRef.current?.send({
        type: "broadcast",
        event: "diagram-sync",
        payload: { ...contentObj, senderId: me.id },
      });
      patch(
        propRoomId,
        SHARE_FILENAME,
        JSON.stringify({ ...syncPayload, ...contentObj }),
      ).catch(() => {});
    }, 400);

    return () => clearTimeout(syncTimerRef.current);
  }, [isSharedRoom, propRoomId, syncPayload, me.id]);

  if (!supabase) return null;

  const displayUsers = onlineUsers.length ? onlineUsers : [me];
  const visibleUsers = displayUsers.slice(0, 5);
  const extraCount = displayUsers.length - visibleUsers.length;

  const avatarStack = (
    <div className="flex items-center gap-2 me-1 select-none">
      <div className="flex items-center -space-x-1.5">
        {visibleUsers.map((user) => {
          const isMe = user.id === me.id;
          return (
            <Tooltip
              key={user.id}
              content={`${user.name}${isMe ? " (You)" : " · Klik untuk spotlight"}`}
              position="bottom"
            >
              <button
                type="button"
                onClick={() => {
                  if (isMe) return;
                  if (!showCursors) setShowCursors(true);
                  window.dispatchEvent(
                    new CustomEvent("drawdb:spotlight-user", {
                      detail: { userId: user.id },
                    }),
                  );
                }}
                className={`w-7 h-7 rounded-full flex items-center justify-center text-sm font-semibold text-white ring-2 ring-white dark:ring-zinc-900 shadow-sm ${
                  isMe
                    ? "cursor-default"
                    : "cursor-pointer hover:scale-105 transition-transform"
                }`}
                style={{ backgroundColor: user.color }}
                aria-label={user.name}
              >
                {avatarLabel(user)}
              </button>
            </Tooltip>
          );
        })}
        {extraCount > 0 && (
          <div className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold bg-zinc-200 dark:bg-zinc-700 text-zinc-700 dark:text-zinc-200 ring-2 ring-white dark:ring-zinc-900">
            +{extraCount}
          </div>
        )}
      </div>
      <Tooltip
        content={showCursors ? "Sembunyikan kursor" : "Tampilkan kursor"}
        position="bottom"
      >
        <button
          onClick={toggleCursors}
          className={`w-7 h-7 rounded-md inline-flex items-center justify-center border border-color transition-colors ${
            showCursors
              ? "bg-blue-500/15 text-blue-500"
              : "opacity-60 hover:opacity-100"
          }`}
          aria-label={showCursors ? "Hide cursors" : "Show cursors"}
          aria-pressed={showCursors}
        >
          <i
            className={`bi ${showCursors ? "bi-cursor-fill" : "bi-cursor"} text-sm`}
          />
        </button>
      </Tooltip>
    </div>
  );

  return (
    <>
      {headerSlot && createPortal(avatarStack, headerSlot)}

      {/* Remote click ripples & mouse cursors */}
      {showCursors && (
        <div className="fixed inset-0 pointer-events-none z-[9997] overflow-hidden">
          {clicks.map((click) => (
            <div
              key={click.rippleId}
              className="absolute -translate-x-1/2 -translate-y-1/2"
              style={projectToLocalStyle(click)}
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
              style={projectToLocalStyle(cursor)}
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
                {cursor.emoji ? `${cursor.emoji} ` : ""}
                {cursor.name}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
