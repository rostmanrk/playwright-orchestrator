import { inject, injectable } from 'inversify';
import type { Project } from '../types/test-info.js';
import { SYMBOLS } from '../symbols.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { Environment } from './shard-environment.js';
import type { EnvironmentPart } from './environment-part.js';

@injectable()
export class SetupProjectManager {
    constructor(@inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter) {}

    /** Runs the setup projects in dependency order; `stop` runs the teardown projects, also after a setup project failed */
    start(environment: Environment): EnvironmentPart<void> {
        const ready = this.runSetupProjects(environment);
        return {
            ready,
            stop: async () => {
                await ready.catch(() => {});
                await this.runTeardownProjects(environment);
            },
        };
    }

    private async runSetupProjects(environment: Environment): Promise<void> {
        const setupOrder = this.topologicalSort(environment.config.projects);
        if (setupOrder.length === 0) return;

        for (const projectName of setupOrder) {
            const promise = this.runDependencyProject(projectName, environment);
            this.reporter.addLoading(`[ Running dependency project "${projectName}" ]`, promise);
            await promise;
        }
    }

    private async runTeardownProjects(environment: Environment): Promise<void> {
        const projects = this.collectTeardownProjects(environment.config.projects);
        if (!projects || projects.length === 0) return;

        for (const projectName of [...projects].reverse()) {
            const promise = this.runDependencyProject(projectName, environment);
            this.reporter.addLoading(`[ Running teardown project "${projectName}" ]`, promise);
            await promise;
        }
    }

    private async runDependencyProject(projectName: string, { config, playwright }: Environment): Promise<void> {
        const args = ['--project', projectName, '--reporter', 'list', ...this.cleanArgs(config.args)];
        const code = await playwright.run(args);
        if (code !== 0) throw new Error(`Project "${projectName}" failed with exit code ${code}`);
    }

    private cleanArgs(args: string[]): string[] {
        const filtered: string[] = [];
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            if (arg === '--project' && i + 1 < args.length) {
                i++;
                continue;
            }
            filtered.push(arg);
        }
        return filtered;
    }

    private collectTeardownProjects(projects: Project[]): string[] {
        const teardownNames = new Set<string>();
        for (const project of projects) {
            if (project.teardown) {
                teardownNames.add(project.teardown);
            }
        }
        return [...teardownNames];
    }

    private topologicalSort(projects: Project[]): string[] {
        const dependencyNames = new Set<string>();
        for (const project of projects) {
            for (const dependency of project.dependencies) {
                dependencyNames.add(dependency);
            }
        }
        if (dependencyNames.size === 0) return [];

        const projectMap = new Map(projects.map((project) => [project.name, project]));
        const inDegree = new Map<string, number>();
        const edges = new Map<string, string[]>();

        for (const name of dependencyNames) {
            inDegree.set(name, 0);
            edges.set(name, []);
        }

        for (const name of dependencyNames) {
            const project = projectMap.get(name);
            if (!project) continue;
            for (const dependency of project.dependencies) {
                if (dependencyNames.has(dependency)) {
                    edges.get(dependency)!.push(name);
                    inDegree.set(name, (inDegree.get(name) ?? 0) + 1);
                }
            }
        }

        const queue = [...dependencyNames].filter((name) => inDegree.get(name) === 0);
        const result: string[] = [];

        while (queue.length > 0) {
            const projectName = queue.shift()!;
            result.push(projectName);
            for (const neighbor of edges.get(projectName) ?? []) {
                const newDegree = inDegree.get(neighbor)! - 1;
                inDegree.set(neighbor, newDegree);
                if (newDegree === 0) queue.push(neighbor);
            }
        }

        if (result.length !== dependencyNames.size) {
            throw new Error('Circular dependency detected among setup projects');
        }
        return result;
    }
}
