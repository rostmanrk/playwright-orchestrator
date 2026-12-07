# Glossary

**Test history**: a test's EMA and its last results (up to the history window), shared by every run. Scheduling orders tests by it, and the report counts fails from it.

**Result recording**: applying one test result to the test history, which gives the new EMA, the trimmed history and the test's report row. Core does it in [result-recording.ts](packages/core/src/adapters/result-recording.ts); an adapter only loads and stores the test history atomically.
