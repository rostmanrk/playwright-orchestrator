/** A part of the shard environment, from the moment it starts */
export interface EnvironmentPart<T> {
    /** Settles when the part has started; rejects when it fails to start */
    ready: Promise<T>;
    /** Stops whatever the part started: safe before `ready` settles, after it rejects and after it resolves */
    stop(): Promise<void>;
}
