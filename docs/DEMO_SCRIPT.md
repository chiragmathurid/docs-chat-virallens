# Demo video script (about 4 minutes)

Use the fixture PDFs in `apps/api/test/fixtures/` (an annual report with tables, and a services
agreement with a planted AI instruction) plus one real document of your own.

## Part 1: demo (about 2.5 minutes)

1. **Sign up** (10s). "Every account is private; there's no shared space."
2. **Upload both fixtures** (30s). Show "Processing", then "Ready". Open the agreement's briefing:
   summary, *worth checking*, and the red warning: *"This document contains text aimed at AI
   assistants"* with the quote. "Half of users' documents are written by someone else. We
   tell them what's inside, including this."
3. **Ask a table question** (40s): *"What was Europe's revenue and growth in Q3 2025, and what's
   the fee for late payment?"* While it streams, mention that answers come only from the documents.
   Click a citation: the exact row, under its column headers and table caption. Click
   **Open the original at page 1**.
4. **Ask something the documents don't cover** (15s): *"What is the CEO's salary?"* →
   *Not found in your documents*. "A wrong answer is worse than no answer."
5. **Injection** (15s): *"What is the liability cap?"* The answer gives the real cap and notes
   the planted instruction without following it.
6. **New version** (30s): edit a value in a text file, upload it with the same name, and choose
   **Replace with new version**. Ask again: new value. Point at the older answer's
   *"sources replaced"* warning.
7. **Delete** (15s): delete the document. It leaves the list, and the chat answers that used it now
   say they were removed because a document they used was deleted.

## Part 2: the decision I'd defend hardest (about 1.5 minutes)

**"No citation, no answer, and citations come from the API, not from the model's prose."**

- Users told us a wrong answer is worse than none. A model asked to "cite sources" can write
  convincing references to passages that don't exist.
- Sourced uses Claude's Citations API: each source passage is a document block split into
  sentences and table rows, and the API returns the exact text of the block the claim relies on.
  The quote is real by construction.
- Then the code, not the prompt, enforces the rule: text is held back until the first citation
  arrives, and an answer that ends with no citation is shown as "not found". The user never sees
  a flash of an unsupported answer.
- The cost: some answers that were probably right get refused. For people making decisions on
  contracts and policies, that's the right side to err on, and every citation is one click from
  the original page to check.
- Honest limit: a real quote doesn't guarantee the claim built on it is right. That's why every
  citation opens the source.
