# n8n-nodes-cituna

This is an n8n community node. It lets you use [Cituna](https://cituna.com) in your n8n workflows.

Cituna tracks how AI engines mention and cite your brand. It asks ChatGPT, Perplexity, Gemini, Claude, Grok, Google AI Overviews and Google AI Mode the questions your buyers ask, then shows where you come up, which sites the engines read, and what to fix next.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/reference/license/) workflow automation platform.

[Installation](#installation)  
[Credentials](#credentials)  
[Operations](#operations)  
[Example workflow](#example-workflow)  
[Usage](#usage)  
[Compatibility](#compatibility)  
[Resources](#resources)  
[Version history](#version-history)

## Installation

1. In n8n, open **Settings**, then **Community nodes**, and select **Install**.
2. Enter `n8n-nodes-cituna` and install it.

The [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) has the details. Newer versions of n8n turn off packages that n8n has not verified. If yours refuses to install this one, start n8n with `N8N_UNVERIFIED_PACKAGES_ENABLED=true`.

## Credentials

You need a Cituna account. API keys come with every paid plan and with the 7-day free trial, which needs no card.

1. In [Cituna](https://cituna.com), open **Integrations**, then **Claude / MCP access**, and click **Generate token**.
2. Copy the key. It starts with `cituna_sk_` and is shown once.
3. In n8n, create a **Cituna API** credential and paste the key. n8n checks it when you save.

A key opens the one Cituna workspace it was made in. You can revoke it on the same page at any time.

## Operations

### Cituna

| Resource | Operation | What you get |
|---|---|---|
| Article | Get Many | The articles AutoSEO wrote for a brand, with their status and address |
| Citation Source | Get Many | The sites AI engines cite for your prompts, how often, and whether each one names you |
| Gap | Get Many | What to fix or write next, with the fix and the page it goes on |
| Scan | Run | A new scan, once it finishes. **It uses your Cituna plan's scan allowance** |
| Visibility | Get | The latest score, and the result for each engine and prompt |

The node also works as a tool for n8n's AI Agent.

### Cituna Trigger

| Event | When it starts your workflow |
|---|---|
| Scan Finished | A brand has a new finished scan. You get its score and the change since the scan before |

## Example workflow

[`examples/next-fixes-to-slack.json`](examples/next-fixes-to-slack.json) posts one Slack message after each scan, with the new score and the next five things to fix.

**Cituna Trigger** (Scan Finished) → **Cituna** (Gap: Get Many, Status: To Do) → **Slack** (Send a Message)

1. Copy the file's contents and paste them onto an empty n8n canvas.
2. In **Cituna Trigger**, select your Cituna credential and your brand.
3. In **Get Next Fixes**, select the same credential. The brand comes from the trigger.
4. In **Send to Slack**, select your Slack credential and a channel.
5. Publish the workflow. In older versions of n8n, switch it to **Active**.

To send an email instead, replace the Slack node and keep its text.

## Usage

### You may not need to run scans

Cituna scans the brands you track on your plan's schedule. Most workflows only need **Cituna Trigger**, or one of the Get operations, and neither uses your scan allowance.

### Running a scan

- **Allowance.** Running a brand's next scheduled scan early uses nothing extra. A scan uses one on-demand scan if you changed the brand's prompts, country or language since the last one, if you do not track the website yet, or if you turn on **Scan Fresh Anyway**. On a plan that scans weekly, so does a repeat on a later day.
- **Untracked websites** are added to your brands.
- **Time.** A scan usually takes a few minutes, and several items are scanned one after another. If you set a timeout on the workflow, leave room for it.
- **If the workflow stops halfway**, the scan carries on in Cituna and its result is saved. Read it with **Visibility: Get** instead of running it again.
- **A repeat within 12 hours is refused** if nothing changed, because it would only give you the same answers. **Scan Fresh Anyway**, under Options, asks the engines again.

### When the trigger starts

- When you publish the workflow, the trigger only notes the latest scan. Your workflow starts with the next one.
- Scans that finish while n8n is off, or between two checks, are not lost.
- A scan can be saved while a few answers are still arriving. The trigger waits for them, for up to an hour. After that the workflow starts with `isPartial` set to `true`.
- `previousScore` and `scoreChange` are empty when the two scans cannot be compared, for example after you change your prompts.

### Reading the results

- An empty value (`null`) means not measured. It never means zero.
- `reusedAnswers` is `true` when a scan used the answers from earlier the same day.
- **Simplify** gives you the main fields. Turn it off for everything the [API](https://cituna.com/developers) returns.
- You can send 120 requests a minute per workspace.

## Compatibility

Tested with n8n 2.50, self-hosted.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [Cituna API documentation](https://cituna.com/developers)
- [Report a problem](https://github.com/Cituna/n8n-nodes-cituna/issues)

## Version history

See the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE.md)
