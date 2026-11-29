// The harness runs as TypeScript under Node's type stripping (`npm run eval`); Jest transpiles it to CommonJS
// without type-checking, which is `npm run compile`.
export default {
    rootDir: '..',
    transform: {
        '^.+\\.ts$': [
            'ts-jest',
            {
                tsconfig: {
                    isolatedModules: true,
                    module: 'commonjs',
                    moduleResolution: 'node10',
                    esModuleInterop: true,
                },
            },
        ],
    },
    clearMocks: true,
    collectCoverage: true,
    // cli.ts only wires process arguments and the real clients into main.ts.
    collectCoverageFrom: ['harness/src/**/*.ts', '!harness/src/cli.ts'],
    coverageDirectory: 'coverage',
    testMatch: ['<rootDir>/harness/tests/**/*.test.ts'],
    // The dispatcher's sandbox blocks watchman (it writes a launchd agent), which crashes Jest (plan G11)
    watchman: false,
};
