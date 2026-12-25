// Hooks the google-login module into the copy of web in the official image.
//
// This happens at build time, rather than by editing the files in this
// repository, for two reasons: the repository can be ahead of or behind the
// release in the base image, and updates from upstream merge without conflicts.
//
// Every edit must match exactly once. If a new release changes one of these
// places, the build fails here instead of producing an image without the login.
import fs from 'node:fs'
import path from 'node:path'

const webDir = path.resolve(process.argv[2])
const button = path.join(
  webDir,
  'modules/google-login/app/views/_google-login-button.pug'
)

function edit(file, pattern, replacement) {
  const filePath = path.join(webDir, file)
  const before = fs.readFileSync(filePath, 'utf-8')
  const matches = before.match(new RegExp(pattern, 'gm')) || []
  if (matches.length !== 1) {
    throw new Error(
      `${file}: expected exactly one match for ${pattern}, found ${matches.length}`
    )
  }
  fs.writeFileSync(
    filePath,
    before.replace(new RegExp(pattern, 'm'), replacement)
  )
}

fs.accessSync(button)
edit(
  'config/settings.defaults.js',
  /^( *)moduleImportSequence: \[$/.source,
  "$&\n$1  'google-login',"
)
edit(
  'config/settings.defaults.js',
  /^( *)viewIncludes: \{\},$/.source,
  `$1viewIncludes: { 'login:before-form': [${JSON.stringify(button)}] },`
)
edit(
  'app/views/user/login.pug',
  /^(\t+)form\(name='loginForm'/.source,
  "$1!= moduleIncludes('login:before-form', locals)\n$&"
)
