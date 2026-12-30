// The parsers the recorder shares with the UI5 library.
import { collected } from "./define.js";
import "../../ui5/src/ui5/odata/vault/core/multipart.js";
import "../../ui5/src/ui5/odata/vault/core/urlPath.js";

const [multipart, urlPath] = collected();

export const { httpMessage, parseMultipart } = multipart;
export const { segment, segments, typedKey } = urlPath;
