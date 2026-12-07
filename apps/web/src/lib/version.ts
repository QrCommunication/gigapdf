import appPackage from "../../../../package.json";
import enginePackage from "../../../../packages/pdf-engine/package.json";

export const APP_VERSION = appPackage.version;
export const LIB_VERSION = enginePackage.dependencies["@qrcommunication/gigapdf-lib"];
