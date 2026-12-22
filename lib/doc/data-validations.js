const _ = require('../utils/under-dash')

class DataValidations {
  constructor(model) {
    this.model = model || {}
  }

  add(address, validation) {
    return (this.model[address] = validation)
  }

  find(address) {
    return _.own(this.model, address)
  }

  remove(address) {
    this.model[address] = undefined
  }
}

module.exports = DataValidations
