import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const limit = 512 * 1024;

async function* readMessages() {
  let pending = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const size = pending.readUInt32LE();
      if (size === 0 || size > limit) throw new Error("Invalid native message size");
      if (pending.length < size + 4) break;
      yield JSON.parse(pending.toString("utf8", 4, size + 4));
      pending = pending.subarray(size + 4);
    }
  }
}

function writeMessage(message) {
  const bytes = Buffer.from(JSON.stringify(message));
  if (bytes.length > limit) throw new Error("Native message exceeds limit");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(bytes.length);
  process.stdout.write(Buffer.concat([header, bytes]));
}

let socket;
let timer;
let closed = false;
function stop(message) {
  if (closed) return;
  closed = true;
  clearTimeout(timer);
  if (message) writeMessage({ type: "error", message });
  socket?.close();
  process.stdin.destroy();
}

try {
  const messages = readMessages();
  const { value: share } = await messages.next();
  if (
    share?.type !== "background" &&
    (share?.type !== "share" ||
      typeof share.threadLink !== "string" ||
      share.threadLink.length > 2048)
  ) {
    throw new Error("Invalid share");
  }
  const { port, endpoint, publicKey } = JSON.parse(
    await NodeFSP.readFile(
      NodePath.join(process.env.LOCALAPPDATA, "T3CodeChromeBridge", "bridge.json"),
      "utf8",
    ),
  );
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof endpoint !== "string" ||
    !/^\/[a-f0-9]{64}$/.test(endpoint) ||
    typeof publicKey !== "string" ||
    !/^[a-zA-Z0-9+/]{59}=$/.test(publicKey)
  ) {
    throw new Error("Invalid desktop bridge");
  }
  const challenge = NodeCrypto.randomBytes(32).toString("hex");
  const key = NodeCrypto.createPublicKey({
    key: Buffer.from(publicKey, "base64"),
    type: "spki",
    format: "der",
  });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Invalid desktop key");
  let verified = false;
  let ready = false;
  socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  timer = setTimeout(
    () => stop("T3 Desktop did not answer. Check that Chrome tab sharing is enabled."),
    7500,
  );
  socket.addEventListener("open", () => socket.send(JSON.stringify({ challenge })));
  socket.addEventListener("message", ({ data }) => {
    try {
      if (closed) return;
      if (typeof data !== "string" || Buffer.byteLength(data) > limit)
        throw new Error("Invalid bridge message");
      const message = JSON.parse(data);
      if (!verified) {
        if (
          typeof message.proof !== "string" ||
          !/^[a-zA-Z0-9+/]{86}==$/.test(message.proof) ||
          !NodeCrypto.verify(
            null,
            Buffer.from(challenge),
            key,
            Buffer.from(message.proof, "base64"),
          )
        ) {
          throw new Error("Invalid desktop proof");
        }
        verified = true;
        socket.send(
          JSON.stringify(
            share.type === "background" ? { background: true } : { threadLink: share.threadLink },
          ),
        );
        return;
      }
      if (message.type === "error") return stop(message.message);
      if (message.type === "ready" && !ready) {
        ready = true;
        clearTimeout(timer);
      } else if (!ready || message.type !== "request") {
        throw new Error("Unexpected bridge message");
      }
      writeMessage(message);
    } catch {
      stop("T3 Desktop returned an invalid message.");
    }
  });
  socket.addEventListener("error", () => stop("Could not connect to this PC’s T3 Desktop bridge."));
  socket.addEventListener("close", () => stop("T3 Desktop disconnected."));
  for await (const reply of messages) {
    if (!ready || typeof reply?.requestId !== "string" || typeof reply.ok !== "boolean") {
      throw new Error("Invalid reply");
    }
    socket.send(JSON.stringify(reply));
  }
  stop();
} catch {
  stop("Chrome tab sharing is unavailable. Check the T3 Desktop setup and try again.");
}
