module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
    { name: 'client-cannot-import-host', severity: 'error', from: { path: '^client/' }, to: { path: '^(host|desktop)/|^(node:)?(fs|sqlite|child_process)$' } },
    { name: 'host-cannot-import-ui', severity: 'error', from: { path: '^host/' }, to: { path: '^(client|desktop)/|node_modules/(react|react-native|expo)/' } },
    { name: 'contracts-stand-alone', severity: 'error', from: { path: '^contracts/' }, to: { pathNot: '^contracts/' } }
  ],
  options: { doNotFollow: { path: 'node_modules' }, tsPreCompilationDeps: true, tsConfig: { fileName: 'tsconfig.json' } }
}
