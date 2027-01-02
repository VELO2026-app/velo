// =============================================================================
// VELO Frontend -- what velo needs of a brand's notification texts (BE-470)
// =============================================================================
// Writes <outFile>, for validate-texts (lib/texts-package.mjs, checkComms):
//
//   {"release": ..., "commit": ..., "types": {"<type>":
//     {"required": true, "channels": {"email": ["subject", "body"], ...}}},
//    "others": ["<type>", ...]}
//
// every notification a person reads, its channels and the fields a template
// has to close there; `others` -- the profile's types that velo sends no person
// (comms' own msg.*, the ones a model reads): known, nothing is asked. Nothing of it is written here: the types and the fields
// are contracts/comms-texts.yaml, the channels of a type comms-profile/
// types.yaml. backend/scripts/check_comms_texts.py --needs holds this file to
// the two by its own reading (CI, comms-texts.yml).
//
// REQUIRED is a type whose words are nowhere but in the template:
//   words: core     velo sends variables alone;
//   words: comms    the letter with the code of the sign-in: comms sends it.
// Not required, and only known:
//   words: request  the words come with the request (an announcement);
//   emitted: false of `core` -- no code of velo sends it.
//
// Run by the Dockerfile; the image carries the file. A contract the two files
// do not agree on fails the build.
//
// Usage: node scripts/export-comms-needs.mjs <outFile> <release> <commit>
// =============================================================================

import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { parse } from 'yaml'

const ROOT = join(import.meta.dirname, '../..')

const isRequired = (record) =>
  record.words === 'comms' || (record.words === 'core' && record.emitted !== false)

/** The needs of the two files' parsed contents; throws when they disagree. */
export function commsNeeds(contract, profile, release, commit) {
  const fields = contract?.channels ?? {}
  const records = contract?.types ?? {}
  const people = Object.entries(profile?.types ?? {}).filter(
    ([, type]) => type.channels?.length > 0 && type.channels.every((c) => c in fields),
  )
  const apart = [
    ...people.map(([type]) => type).filter((type) => !(type in records)),
    ...Object.keys(records).filter((type) => !people.some(([known]) => known === type)),
  ]
  if (apart.length > 0)
    throw new Error(`the contract and the profile disagree on: ${apart.join(', ')}`)
  const types = Object.fromEntries(
    people.map(([type, { channels }]) => [
      type,
      {
        required: isRequired(records[type]),
        channels: Object.fromEntries(channels.map((c) => [c, fields[c].required])),
      },
    ]),
  )
  const all = Object.values(types)
  if (!all.some((type) => type.required)) throw new Error('no notification is required')
  if (all.some((type) => Object.values(type.channels).some((names) => !(names?.length > 0))))
    throw new Error('a channel of the contract has no required field')
  if (!release || !commit) throw new Error('the release and the commit of the build are required')
  const others = Object.keys(profile.types).filter((type) => !(type in types))
  return { release, commit, types, others }
}

/** The needs of the repository at `root`. */
export function readCommsNeeds(release, commit, root = ROOT) {
  const read = (file) => parse(readFileSync(join(root, file), 'utf8'))
  return commsNeeds(
    read('contracts/comms-texts.yaml'),
    read('comms-profile/types.yaml'),
    release,
    commit,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [outFile, release, commit] = process.argv.slice(2)
  if (!outFile) {
    console.error('usage: export-comms-needs <outFile> <release> <commit>')
    process.exit(2)
  }
  const needs = readCommsNeeds(release, commit)
  writeFileSync(outFile, JSON.stringify(needs))
  const all = Object.values(needs.types)
  console.log(
    `export-comms-needs: ${all.filter((t) => t.required).length} of ${all.length} types required -> ${outFile}`,
  )
}
