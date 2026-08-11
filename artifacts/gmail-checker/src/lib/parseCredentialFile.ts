import * as XLSX from "xlsx";

export type ParsedCredential = {
  email: string;
  password: string;
  totp?: string;
};

const EMAIL_ALIASES = ["email", "username", "user", "mail", "e-mail", "gmail"];
const PASS_ALIASES = ["password", "pass", "pwd"];
const TOTP_ALIASES = [
  "2fa",
  "2fa secret",
  "2fasecret",
  "totp",
  "totp secret",
  "totpsecret",
  "two factor",
  "twofactor",
  "two factor secret",
];

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

function cellText(value: unknown): string {
  if (value == null) return "";
  return String(value).trim();
}

function looksLikeHeaderRow(cells: string[]): boolean {
  const normalized = cells.map(normalizeHeader);
  return normalized.some(cell =>
    EMAIL_ALIASES.some(alias => cell === alias || cell.includes(alias))
    || PASS_ALIASES.some(alias => cell === alias || cell.includes(alias))
    || TOTP_ALIASES.some(alias => cell === alias || cell.includes(alias)),
  );
}

function pickColumnIndex(headers: string[], aliases: string[]): number {
  for (let i = 0; i < headers.length; i++) {
    const header = normalizeHeader(headers[i] ?? "");
    if (!header) continue;
    if (aliases.some(alias => header === alias || header.includes(alias))) return i;
  }
  return -1;
}

function buildCredential(email: string, password: string, totp?: string): ParsedCredential | null {
  const cleanEmail = email.trim();
  const cleanPassword = password.trim();
  const cleanTotp = totp?.replace(/\s+/g, "").trim();
  if (!cleanEmail || !cleanPassword) return null;
  if (cleanEmail.toLowerCase() === "email" || cleanEmail.toLowerCase() === "username") return null;
  return {
    email: cleanEmail,
    password: cleanPassword,
    ...(cleanTotp ? { totp: cleanTotp } : {}),
  };
}

function parseRows(rows: unknown[][]): ParsedCredential[] {
  const nonEmptyRows = rows
    .map(row => (Array.isArray(row) ? row : []).map(cellText))
    .filter(row => row.some(Boolean));
  if (nonEmptyRows.length === 0) return [];

  const firstRow = nonEmptyRows[0] ?? [];
  const hasHeader = looksLikeHeaderRow(firstRow);
  const dataRows = hasHeader ? nonEmptyRows.slice(1) : nonEmptyRows;
  const headers = hasHeader ? firstRow : ["Email", "Password", "2FA Secret"];

  const emailIdx = pickColumnIndex(headers, EMAIL_ALIASES);
  const passIdx = pickColumnIndex(headers, PASS_ALIASES);
  const totpIdx = pickColumnIndex(headers, TOTP_ALIASES);

  const resolvedEmailIdx = emailIdx >= 0 ? emailIdx : 0;
  const resolvedPassIdx = passIdx >= 0 ? passIdx : 1;
  const resolvedTotpIdx = totpIdx >= 0 ? totpIdx : 2;

  const credentials: ParsedCredential[] = [];
  for (const row of dataRows) {
    const credential = buildCredential(
      row[resolvedEmailIdx] ?? "",
      row[resolvedPassIdx] ?? "",
      row[resolvedTotpIdx] ?? "",
    );
    if (credential) credentials.push(credential);
  }
  return credentials;
}

export function parseCredentialsFromWorkbook(workbook: XLSX.WorkBook): ParsedCredential[] {
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];

  const objectRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
  if (objectRows.length > 0) {
    const credentials: ParsedCredential[] = [];
    for (const row of objectRows) {
      const normalized = Object.fromEntries(
        Object.entries(row).map(([key, value]) => [normalizeHeader(key), cellText(value)]),
      );
      const email = EMAIL_ALIASES.map(alias => normalized[alias]).find(Boolean)
        ?? Object.entries(normalized).find(([key]) => EMAIL_ALIASES.some(alias => key.includes(alias)))?.[1]
        ?? "";
      const password = PASS_ALIASES.map(alias => normalized[alias]).find(Boolean)
        ?? Object.entries(normalized).find(([key]) => PASS_ALIASES.some(alias => key.includes(alias)))?.[1]
        ?? "";
      const totp = TOTP_ALIASES.map(alias => normalized[alias]).find(Boolean)
        ?? Object.entries(normalized).find(([key]) => TOTP_ALIASES.some(alias => key.includes(alias)))?.[1]
        ?? "";
      const credential = buildCredential(email, password, totp);
      if (credential) credentials.push(credential);
    }
    if (credentials.length > 0) return credentials;
  }

  const matrixRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" });
  return parseRows(matrixRows);
}

export async function parseCredentialsFromFile(file: File): Promise<ParsedCredential[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array" });
  return parseCredentialsFromWorkbook(workbook);
}

export function credentialsToInputText(credentials: ParsedCredential[]): string {
  return credentials
    .map(c => [c.email, c.password, c.totp].filter(Boolean).join(":"))
    .join("\n");
}
