// The library ships its types for the ESM build only; the app imports the UMD
// build (one self-contained file, no npm dependencies of its own) and declares
// the slice it uses in platform/meet-lib.ts.
declare module 'lib-jitsi-meet/dist/umd/lib-jitsi-meet.min.js' {
  const library: unknown
  export default library
}
