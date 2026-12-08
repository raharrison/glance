/// <reference types="vite/client" />

/** Built by the material-icons plugin in vite.config.ts: lookup tables, keys lowercased, values SVG file names. */
declare module "virtual:material-icons" {
  const icons: {
    file: string;
    folder: string;
    folderOpen: string;
    fileNames: Record<string, string>;
    fileExtensions: Record<string, string>;
    folderNames: Record<string, string>;
    /** Only where the open icon is not the closed one plus "-open" */
    folderNamesOpen: Record<string, string>;
  };
  export default icons;
}
