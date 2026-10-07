module.exports = (req, res) => {
  res.status(200);
  res.type('text/plain');
  res.send('PING OK node=' + process.version + ' path=' + req.url);
};
