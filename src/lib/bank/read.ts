import { parseCsv } from "./csv";
import { OfxFormatError, parseOfx, type OfxStatement } from "./ofx";
import { isRevolut, parseRevolut } from "./revolut";

export type StatementFile = { name: string; data: Uint8Array };
export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 5_000_000;

/** Fichiers déposés (OFX du CIC, CSV Revolut) → relevés. Le format se lit dans le contenu, pas dans l'extension. */
export function readStatements(files: StatementFile[]): OfxStatement[] {
  if (!files.length) throw new OfxFormatError("Choose a bank statement.");
  if (files.length > MAX_FILES) throw new OfxFormatError(`Too many files (${MAX_FILES} maximum).`);
  return files.flatMap((f) => {
    if (f.data.length > MAX_FILE_BYTES) throw new OfxFormatError(`${f.name}: file too large (5 MB maximum).`);
    try {
      if (/<OFX/i.test(Buffer.from(f.data.subarray(0, 2000)).toString("latin1"))) return parseOfx(f.data);
      const text = new TextDecoder().decode(f.data);
      if (isRevolut(parseCsv(text))) return parseRevolut(text);
    } catch (e) {
      if (e instanceof OfxFormatError) throw new OfxFormatError(`${f.name}: ${e.message}`);
      throw e;
    }
    throw new OfxFormatError(`${f.name}: unrecognised file (expected an OFX statement or a Revolut CSV export).`);
  });
}
