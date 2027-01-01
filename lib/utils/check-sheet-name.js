// Returns the name that a new or renamed sheet gets among the other sheets of
// its workbook, or throws if Excel doesn't take it
module.exports = (name, id, others) => {
  const isTaken = (candidate) => {
    const lowerCase = candidate.toLowerCase()
    return others.some((ws) => ws.name.toLowerCase() === lowerCase)
  }

  if (name === undefined) {
    while (isTaken(`sheet${id}`)) id++
    return `sheet${id}`
  }

  if (typeof name !== 'string') {
    throw new Error('The name has to be a string.')
  }

  // XML makes a space of a line break or tab in the name of a sheet, but not in
  // a reference to it, and it can't have other control characters
  name = name
    .replace(/[\t\n\r]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\ufffe\uffff]/g, '')

  if (name === '') {
    throw new Error("The name can't be empty.")
  }

  if (name === 'History') {
    throw new Error(
      'The name "History" is protected. Please use a different name.',
    )
  }

  // Illegal character in worksheet name: asterisk (*), question mark (?),
  // colon (:), forward slash (/ \), or bracket ([])
  if (/[*?:/\\[\]]/.test(name)) {
    throw new Error(
      `Worksheet name ${name} cannot include any of the following characters: * ? : \\ / [ ]`,
    )
  }

  if (/(^')|('$)/.test(name)) {
    throw new Error(
      `The first or last character of worksheet name cannot be a single quotation mark: ${name}`,
    )
  }

  if (name.length > 31) {
    console.warn(
      `Worksheet name ${name} exceeds 31 chars. This will be truncated`,
    )
    // without a quotation mark or half an emoji at its new end
    name = name.substring(0, 31).replace(/['\ud800-\udbff]+$/, '')
  }

  if (isTaken(name)) {
    throw new Error(`Worksheet name already exists: ${name}`)
  }

  return name
}
