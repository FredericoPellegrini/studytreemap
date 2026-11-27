import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

// =========================================================================
// COLE AQUI AS CREDENCIAIS DO SEU PROJETO FIREBASE:
// =========================================================================
const firebaseConfig = {
  apiKey: "AIzaSyBg9OYfZi6y3nhJaq6WVnMYUStIm0-sw84",
  authDomain: "studytreemap.firebaseapp.com",
  projectId: "studytreemap",
  storageBucket: "studytreemap.firebasestorage.app",
  messagingSenderId: "100698296384",
  appId: "1:100698296384:web:54132f39c519099790cfa5"
};
// =========================================================================

const isConfigured = firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("COLE_AQUI");

const KA_S = "studytreemap_syllabus_v1";
const KA_P = "studytreemap_progress_v1";
const KB_S = "treemap-estudos-dados";
const KB_P = "treemap-estudos-progresso";

const readJSON = (k, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(k));
    return v ?? fallback;
  } catch {
    return fallback;
  }
};

const writeJSON = (k, val) => {
  try {
    localStorage.setItem(k, JSON.stringify(val));
  } catch {}
};

let db = null;
let auth = null;
let currentUser = null;
let unsubscribeDoc = null;
let pushTimer = null;
let syncStatus = isConfigured ? "offline" : "unconfigured"; // 'unconfigured' | 'offline' | 'syncing' | 'synced' | 'error'

function notifyUI() {
  window.dispatchEvent(new Event("cloud-sync-updated"));
  renderAuthWidgets();
}

function renderAuthWidgets() {
  const slots = document.querySelectorAll("#cloud-auth-slot");
  slots.forEach((slot) => {
    if (!isConfigured) {
      slot.innerHTML = `
        <button type="button" onclick="alert('Abra o arquivo cloud-sync.js e cole as chaves do seu projeto Firebase para ativar a nuvem.')"
          style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:10px;font-size:12px;font-weight:600;background:#1e293b;color:#fbbf24;border:1px solid #f59e0b55;cursor:pointer;">
          ☁️ Configurar Nuvem
        </button>`;
      return;
    }

    if (!currentUser) {
      slot.innerHTML = `
        <button type="button" data-cloud-login
          style="display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:10px;font-size:12px;font-weight:700;background:#0284c7;color:#fff;border:1px solid #38bdf866;cursor:pointer;white-space:nowrap;">
          ☁️ Entrar com Google
        </button>`;
      slot.querySelector("[data-cloud-login]").onclick = loginWithGoogle;
      return;
    }

    const firstName = (currentUser.displayName || currentUser.email || "Conta").split(" ")[0];
    const badgeText =
      syncStatus === "syncing"
        ? "Sincronizando..."
        : syncStatus === "error"
          ? "Erro nuvem"
          : "Nuvem ✓";
    const badgeColor =
      syncStatus === "syncing"
        ? "#38bdf8"
        : syncStatus === "error"
          ? "#fb7185"
          : "#34d399";

    slot.innerHTML = `
      <div style="display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:10px;background:#0f172a;border:1px solid #334155;font-size:11px;color:#e2e8f0;">
        <span style="font-weight:700;color:${badgeColor};">${badgeText}</span>
        <span style="opacity:.75;max-width:75px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${firstName}</span>
        <button type="button" data-cloud-logout title="Sair da conta Google"
          style="background:#1e293b;color:#94a3b8;border:1px solid #334155;border-radius:6px;padding:2px 6px;font-size:10px;cursor:pointer;">
          Sair
        </button>
      </div>`;
    slot.querySelector("[data-cloud-logout]").onclick = logoutGoogle;
  });
}

async function loginWithGoogle() {
  if (!auth) return;
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err.code === "auth/popup-blocked" || err.code === "auth/cancelled-popup-request") {
      await signInWithRedirect(auth, provider);
    } else {
      console.error("Erro no login Google:", err);
      alert("Não foi possível entrar com o Google: " + err.message);
    }
  }
}

async function logoutGoogle() {
  if (!auth) return;
  if (unsubscribeDoc) {
    unsubscribeDoc();
    unsubscribeDoc = null;
  }
  await signOut(auth);
}

// Mescla progresso local e da nuvem sem perder nenhuma etapa concluída
function mergeProgressA(localA, cloudA) {
  const merged = { ...(cloudA || {}) };
  for (const [id, loc] of Object.entries(localA || {})) {
    const cld = merged[id];
    if (!cld) {
      merged[id] = loc;
      continue;
    }
    const item = { ...cld };
    for (const k of ["studied", "r1", "r2", "r3", "r4"]) {
      if (loc[k] && !cld[k]) {
        item[k] = true;
        item[k + "At"] = loc[k + "At"] || new Date().toISOString();
      }
    }
    if ((!cld.notes || !cld.notes.trim()) && loc.notes && loc.notes.trim()) {
      item.notes = loc.notes;
    }
    merged[id] = item;
  }
  return merged;
}

async function pushNowToCloud() {
  if (!db || !currentUser) return;
  syncStatus = "syncing";
  renderAuthWidgets();
  try {
    const payload = {
      syllabus: readJSON(KA_S, null) || readJSON(KB_S, null),
      progressA: readJSON(KA_P, {}),
      progressB: readJSON(KB_P, {}),
      updatedAt: new Date().toISOString()
    };
    await setDoc(doc(db, "usuarios", currentUser.uid), payload, { merge: true });
    syncStatus = "synced";
  } catch (err) {
    console.error("Erro ao salvar na nuvem:", err);
    syncStatus = "error";
  }
  renderAuthWidgets();
}

function schedulePush() {
  if (!db || !currentUser) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNowToCloud, 650);
}

if (isConfigured) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);

  onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    if (unsubscribeDoc) {
      unsubscribeDoc();
      unsubscribeDoc = null;
    }

    if (!user) {
      syncStatus = "offline";
      renderAuthWidgets();
      return;
    }

    syncStatus = "syncing";
    renderAuthWidgets();

    const userRef = doc(db, "usuarios", user.uid);

    try {
      const initialSnap = await getDoc(userRef);
      const localSyl = readJSON(KA_S, null) || readJSON(KB_S, null);
      const localProgA = readJSON(KA_P, {});

      if (!initialSnap.exists()) {
        // Primeiro acesso: envia dados locais para a nuvem
        await pushNowToCloud();
      } else {
        const cloudData = initialSnap.data();
        const hasLocalProgress = Object.keys(localProgA).length > 0;
        const hasCloudProgress = cloudData.progressA && Object.keys(cloudData.progressA).length > 0;

        if (hasLocalProgress && !hasCloudProgress) {
          await pushNowToCloud();
        } else {
          // Mescla o que estiver no aparelho com o que está na nuvem
          const finalSyl = cloudData.syllabus || localSyl;
          const mergedA = mergeProgressA(localProgA, cloudData.progressA || {});
          if (finalSyl) {
            writeJSON(KA_S, finalSyl);
            writeJSON(KB_S, finalSyl);
          }
          writeJSON(KA_P, mergedA);
          if (window.SYNC && finalSyl) {
            writeJSON(KB_P, window.SYNC.aToB(mergedA, finalSyl));
          } else if (cloudData.progressB) {
            writeJSON(KB_P, cloudData.progressB);
          }
          notifyUI();
          await pushNowToCloud();
        }
      }

      // Escuta em tempo real alterações vindas de outros dispositivos
      unsubscribeDoc = onSnapshot(userRef, (snap) => {
        if (!snap.exists() || snap.metadata.hasPendingWrites) return;
        const d = snap.data();
        if (d.syllabus) {
          writeJSON(KA_S, d.syllabus);
          writeJSON(KB_S, d.syllabus);
        }
        if (d.progressA) {
          writeJSON(KA_P, d.progressA);
          if (window.SYNC && d.syllabus) {
            writeJSON(KB_P, window.SYNC.aToB(d.progressA, d.syllabus));
          } else if (d.progressB) {
            writeJSON(KB_P, d.progressB);
          }
        }
        syncStatus = "synced";
        notifyUI();
      });
    } catch (err) {
      console.error("Falha na sincronização inicial:", err);
      syncStatus = "error";
      renderAuthWidgets();
    }
  });
}

window.CLOUD_SYNC = {
  schedulePush,
  pushNowToCloud
};

window.addEventListener("DOMContentLoaded", renderAuthWidgets);