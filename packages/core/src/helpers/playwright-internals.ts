import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { FullConfig } from 'playwright/test';

/** One entry of the config's `webServer` option */
export type WebServerOptions = NonNullable<FullConfig['webServer']>;

/** The resolved config Playwright's config loader returns, with the fields the orchestrator reads */
export interface PlaywrightConfig {
    config: FullConfig;
    configDir: string;
    globalSetups: string[];
    globalTeardowns: string[];
    webServers: WebServerOptions[];
}

export interface WebServerReporter {
    onStdOut(text: string): void;
    onStdErr(text: string): void;
}

export interface WebServer {
    /** Starts the server and resolves once it is ready */
    setup(configDir: string, reporter: WebServerReporter): Promise<void>;
    teardown(): Promise<void>;
}

/** A teardown function a global setup file may return */
export type GlobalTeardown = () => Promise<void> | void;

/** The function a global setup or teardown file exports */
export type GlobalHook = (config: FullConfig) => Promise<GlobalTeardown | void> | GlobalTeardown | void;

export type GlobalHookLoader = (config: PlaywrightConfig, file: string) => Promise<GlobalHook>;

const req = createRequire(join(process.cwd(), 'package.json'));

export async function loadPlaywrightConfig(configFile: string): Promise<PlaywrightConfig> {
    const { loadConfig, resolveConfigLocation } = loadPlaywrightModule('lib/common/configLoader', 'loadConfig');
    const location = resolveConfigLocation(resolve(configFile));
    return (await loadConfig(location, {})) as PlaywrightConfig;
}

export function createWebServer(options: WebServerOptions): WebServer {
    const { webServer } = loadPlaywrightModule('lib/plugins', 'webServer');
    const plugin = webServer(options);
    return {
        setup: (configDir, reporter) => plugin.setup(null, configDir, reporter),
        teardown: () => plugin.teardown(),
    };
}

export function getGlobalHookLoader(): GlobalHookLoader {
    // Old Playwright: loadGlobalHook exported from loadUtils
    const loadUtils = findPlaywrightModule('lib/runner/loadUtils', 'loadGlobalHook');
    if (loadUtils) return loadUtils.loadGlobalHook;
    // Playwright 1.60+: loadGlobalHook removed from exports, use transform.requireOrImport
    const common = loadPwAbsolute('lib/common/index.js');
    const requireOrImport: ((file: string) => Promise<unknown>) | undefined = common.transform?.requireOrImport;
    if (typeof requireOrImport !== 'function') {
        throw new Error('Cannot find loadGlobalHook or transform.requireOrImport in Playwright internals');
    }
    return async (config, file) => {
        const resolvedPath = resolve(config.config.rootDir, file);
        let fn = await requireOrImport(resolvedPath);
        if (fn && typeof fn === 'object' && 'default' in fn) fn = (fn as any).default;
        if (typeof fn !== 'function') throw new Error(`${file} must export a single function`);
        return fn as GlobalHook;
    };
}

function isModuleResolutionError(e: any): boolean {
    return (
        e.code === 'MODULE_NOT_FOUND' ||
        e.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' ||
        e.code === 'ERR_UNSUPPORTED_DIR_IMPORT'
    );
}

function loadPwAbsolute(relPath: string): any {
    return req(join(dirname(req.resolve('playwright/package.json')), relPath));
}

/** An internal module used, by its path in the playwright package */
type InternalModule = 'lib/plugins' | 'lib/runner/loadUtils' | 'lib/common/configLoader';

/** Where Playwright 1.60+ consolidated each internal module */
const CONSOLIDATED_MODULES: Record<InternalModule, { file: string; namespace?: string }> = {
    'lib/plugins': { file: 'lib/runner/index.js' },
    'lib/runner/loadUtils': { file: 'lib/runner/index.js' },
    'lib/common/configLoader': { file: 'lib/common/index.js', namespace: 'configLoader' },
};

function loadPlaywrightModule(module: InternalModule, requiredExport: string): any {
    const loaded = findPlaywrightModule(module, requiredExport);
    if (!loaded) throw new Error(`Cannot find ${requiredExport} of playwright/${module} in Playwright internals`);
    return loaded;
}

/** Tries each location the module had across Playwright versions, skipping ones without `requiredExport` */
function findPlaywrightModule(module: InternalModule, requiredExport: string): any {
    const { file, namespace } = CONSOLIDATED_MODULES[module];
    const locations = [
        // Package subpath (old Playwright without exports restrictions)
        () => req(`playwright/${module}`),
        // Absolute path (exports map restriction but file exists)
        () => loadPwAbsolute(`${module}.js`),
        // Playwright 1.60+: modules consolidated into index.js files
        () => {
            const consolidated = loadPwAbsolute(file);
            return namespace ? consolidated[namespace] : consolidated;
        },
    ];
    for (const load of locations) {
        let loaded: any;
        try {
            loaded = load();
        } catch (e: any) {
            if (!isModuleResolutionError(e)) throw e;
            continue;
        }
        if (typeof loaded?.[requiredExport] === 'function') return loaded;
    }
    return undefined;
}
