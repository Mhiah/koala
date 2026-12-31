// Runs the website and the return job together on a host such as Railway. If
// either stops, the whole program stops and the host starts it again.
//
// Needs KOALA_SOLANA_KEY_VALUE, KOALA_HOME_KEY_VALUE and KOALA_VIBED_KEY_VALUE,
// and a disk that outlives restarts: it remembers which cards were paid for.
import path from "node:path";

const disk = process.env.RAILWAY_VOLUME_MOUNT_PATH ?? process.env.KOALA_DISK;
if (!disk) throw new Error("attach a disk first, or a restart could forget a card payment");
Object.assign(process.env, { KOALA_STATE: path.join(disk, "job.json"), KOALA_APP_STATE: path.join(disk, "app.json"), KOALA_GIFT_KEY: path.join(disk, "gift.key"), HOST: "0.0.0.0", KOALA_HTTPS: "1", KOALA_BEHIND_PROXY: "1" });
for (const name of ["SIGTERM", "SIGINT"]) process.on(name, () => process.exit(0));
await Promise.all([import("./src/main.mjs"), import("./app/main.mjs")]);
