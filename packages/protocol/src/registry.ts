// The published no-identity/0.2 field registry. It is plain data: a service or agent may load a
// newer version, or a registry with additional fields, without changing SDK code.
// Element names follow Apple's documented mdoc profiles (ISO/IEC 18013-5 mDL and the
// ISO/IEC 23220 photo ID used for Digital ID from a U.S. passport) and Google's documented
// ID pass attributes. A driver's license number is never mapped to a passport number, and
// an ID pass document number is not mapped until a live sandbox run shows what it holds.
//
// The entries listed for one field are alternatives, most preferred first. Sources disagree on
// the photo ID: Apple's response documentation names given_name_unicode and family_name_unicode
// and a birth_date object that holds the date; Google's photo ID pass and Multipaz 0.102.0 name
// given_name and family_name; Multipaz's birth_date is an object that holds the date. Both names
// and both date shapes are listed. The _unicode names are requested over Annex C only: Apple Wallet
// is reached on the web through org-iso-mdoc alone, and an OpenID4VP wallet that ignores DCQL
// claim_sets would treat both names as required. The _latin1 names Apple and Google also document
// are left out on purpose, so a wallet that holds every variant discloses as few as possible.

import type { RegistryDocument } from "./fields.ts";

export const MDL = "org.iso.18013.5.1.mDL";
export const PHOTO_ID = "org.iso.23220.photoid.1";
export const GOOGLE_ID_PASS = "com.google.wallet.idcard.1";

const mdl = (element: string) => ({ [MDL]: [{ namespace: "org.iso.18013.5.1", element }] });
const ANNEX_C_ONLY = ["org-iso-mdoc"];
const photo = (...sources: (string | { element: string; path?: string[]; protocols?: string[] })[]) => ({ [PHOTO_ID]: sources.map(s => ({ namespace: "org.iso.23220.1", ...(typeof s === "string" ? { element: s } : s) })) });
const idPass = (element: string) => ({ [GOOGLE_ID_PASS]: [{ namespace: "org.iso.18013.5.1", element }] });

export const DEFAULT_FIELD_REGISTRY: RegistryDocument = {
  registry: "no-identity/0.2-fields",
  version: 4,
  fields: [
    { id: "person.given_name", label: "given name", format: "\\p{L}[\\p{L}\\p{M} '\\-.]{0,99}", elements: { ...mdl("given_name"), ...photo({ element: "given_name_unicode", protocols: ANNEX_C_ONLY }, "given_name"), ...idPass("given_name") } },
    { id: "person.family_name", label: "family name", format: "\\p{L}[\\p{L}\\p{M} '\\-.]{0,99}", elements: { ...mdl("family_name"), ...photo({ element: "family_name_unicode", protocols: ANNEX_C_ONLY }, "family_name"), ...idPass("family_name") } },
    { id: "person.birth_date", label: "date of birth", format: "\\d{4}-\\d{2}-\\d{2}", elements: { ...mdl("birth_date"), ...photo("birth_date", { element: "birth_date", path: ["birth_date"] }), ...idPass("birth_date") } },
    { id: "person.age_over_18", label: "whether you are at least 18", format: "true|false", elements: { ...mdl("age_over_18"), ...photo("age_over_18"), ...idPass("age_over_18") } },
    { id: "person.age_over_21", label: "whether you are at least 21", format: "true|false", elements: { ...mdl("age_over_21"), ...photo("age_over_21"), ...idPass("age_over_21") } },
    { id: "person.nationality", label: "nationality", format: "[A-Z]{2}", elements: { ...mdl("nationality"), ...photo("nationality"), ...idPass("nationality") } },
    { id: "document.passport_number", label: "passport number", format: "[A-Z0-9]{6,12}", elements: photo("document_number") },
    { id: "document.driving_licence_number", label: "driving licence number", format: "[A-Z0-9-]{4,20}", elements: mdl("document_number") },
  ],
};
