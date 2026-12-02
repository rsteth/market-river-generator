# Market River native writer

This production root owns deployment, private subdomain settings and cron.
The immutable image and prepared Worker version are pinned in the tracked
non-secret release variables. Wrangler supplies named container image metadata
that the pinned Terraform Worker-version resource does not directly expose;
the versioned `render_named_version.py` generates that configuration and
`wrangler versions upload` prepares and uploads it without deploying it.
Do not replace the prepared use of the named image with a bare registry
digest environment variable: the hosted scratch failed during startup on
that path. The named-image variant passed a full scratch run and restart.

The writer reads the Replicate value from Cloudflare Secrets Store by reference
and uses its native archive binding for R2. No application storage key, and
no raw Replicate value in this Terraform state. Preserve the closed public
writer surface. Check AWS tasks, all paid dispatch schedule states, and
current-session claims immediately before applying an armed plan, then pass
`-var=aws_writer_fence_verified=true` for that apply only. Do not casually apply
the old AWS root with its default enabled state while Cloudflare is active.
If rollback is needed, first set Cloudflare's schedule list to empty and
verify it remotely, wait for any Cloudflare attempt, and reconcile claims
back to AWS before restoring the AWS scheduler. Verify both AWS feeds and
linked assets before repointing stethem.com; don't force-run a render.
