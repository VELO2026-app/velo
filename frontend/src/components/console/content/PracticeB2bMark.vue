<!--
  VELO Frontend -- PracticeB2bMark (FE-370, FE-375)

  The mark of a company's session. It says whose the session is; where it is
  held is one choice for the whole instance (PM-34), shown by the "instance"
  tab of the settings.

  Only a demo build has the fact (api/adminPracticeExtras.ts).
-->

<template>
  <span class="practice-b2b" data-testid="practice-b2b" data-demo="demo-practice:b2b">B2B</span>
</template>

<style scoped>
/* A filled mark: it says whose the session is, not what state it is in. */
.practice-b2b {
  align-self: flex-start;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--velo-radius-badge);
  background: var(--velo-primary);
  font-size: var(--velo-fs-12);
  color: var(--velo-on-accent);
  white-space: nowrap;
}
</style>
