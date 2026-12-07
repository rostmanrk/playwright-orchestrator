const ER_LOCK_DEADLOCK = 1213;
const MAX_ATTEMPTS = 5;

/** Runs `action` again when InnoDB picks it as a deadlock victim; `action` must be safe to repeat */
export async function withDeadlockRetry<T>(action: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await action();
        } catch (error) {
            const isDeadlock = (error as { errno?: number }).errno === ER_LOCK_DEADLOCK;
            if (!isDeadlock || attempt >= MAX_ATTEMPTS) throw error;
        }
    }
}
