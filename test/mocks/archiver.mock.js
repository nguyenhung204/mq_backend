module.exports = function archiver() {
  return {
    pipe() {
      return this;
    },
    append() {
      return this;
    },
    directory() {
      return this;
    },
    file() {
      return this;
    },
    finalize() {
      return Promise.resolve();
    },
    on() {
      return this;
    },
  };
};
