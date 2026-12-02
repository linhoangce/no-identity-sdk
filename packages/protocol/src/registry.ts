// The published no-identity/0.2 field registry. It is plain data: a service or agent may load a
// newer version, or a registry with additional fields, without changing SDK code.
// Element names follow Apple's documented mdoc profiles (ISO/IEC 18013-5 mDL and the
// ISO/IEC 23220 photo ID used for Digital ID from a U.S. passport) and Google's documented
// ID pass attributes. A driver's license number is never mapped to a passport number, and
// an ID pass document number is not mapped until a live sandbox run shows what it holds.

import type { RegistryDocument } from "./fields.ts";

export const MDL = "org.iso.18013.5.1.mDL";
export const PHOTO_ID = "org.iso.23220.photoid.1";
export const GOOGLE_ID_PASS = "com.google.wallet.idcard.1";

const mdl = (element: string) => ({ [MDL]: [{ namespace: "org.iso.18013.5.1", element }] });
const photo = (element: string) => ({ [PHOTO_ID]: [{ namespace: "org.iso.23220.1", element }] });
const idPass = (element: string) => ({ [GOOGLE_ID_PASS]: [{ namespace: "org.iso.18013.5.1", element }] });

export const DEFAULT_FIELD_REGISTRY: RegistryDocument = {
  registry: "no-identity/0.2-fields",
  version: 2,
  fields: [
    { id: "person.given_name", label: "given name", format: "\\p{L}[\\p{L}\\p{M} '\\-.]{0,99}", elements: { ...mdl("given_name"), ...photo("given_name_unicode"), ...idPass("given_name") } },
    { id: "person.family_name", label: "family name", format: "\\p{L}[\\p{L}\\p{M} '\\-.]{0,99}", elements: { ...mdl("family_name"), ...photo("family_name_unicode"), ...idPass("family_name") } },
    { id: "person.birth_date", label: "date of birth", format: "\\d{4}-\\d{2}-\\d{2}", elements: { ...mdl("birth_date"), ...photo("birth_date"), ...idPass("birth_date") } },
    { id: "person.nationality", label: "nationality", format: "[A-Z]{2}", elements: { ...mdl("nationality"), ...photo("nationality"), ...idPass("nationality") } },
    { id: "document.passport_number", label: "passport number", format: "[A-Z0-9]{6,12}", elements: photo("document_number") },
    { id: "document.driving_licence_number", label: "driving licence number", format: "[A-Z0-9-]{4,20}", elements: mdl("document_number") },
  ],
};
