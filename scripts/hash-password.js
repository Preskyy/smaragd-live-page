// Erzeugt einen scrypt-Hash für ADMIN_PASSWORD_HASH in der .env
//   npm run hash-password            -> fragt das Passwort ab (ohne Anzeige)
//   npm run hash-password -- "pw"    -> nimmt das Passwort als Argument
import crypto from "node:crypto";
import readline from "node:readline";

function hash(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  // ":" als Trenner – Docker Compose würde "$" in .env-Dateien als Variable ersetzen
  return `scrypt:${salt.toString("hex")}:${key.toString("hex")}`;
}

const arg = process.argv[2];
if (arg) {
  console.log(hash(arg));
} else {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes("Passwort")) process.stdout.write(s); };
  rl.question("Passwort: ", (pw) => {
    rl.close();
    process.stdout.write("\n");
    console.log(hash(pw));
  });
}
