<!--
  VELO Frontend -- A line of text in an email form (FE-289)

  The centred line the email sign-up and the password reset say things in: the
  letter went here, a refusal, "a new code was sent". Pass `role` for the ones
  a screen reader should read out (alert, status).
-->

<template>
  <p class="email-form-note"><slot /></p>
</template>

<style scoped>
.email-form-note {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0;
  line-height: 1.4;
  text-align: center;
  overflow-wrap: anywhere;
}
</style>
