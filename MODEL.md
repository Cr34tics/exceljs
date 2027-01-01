# Workbook Model

The workbook and its components define a simple JavaScript Object model which can be accessed and manipulated if desired.

## Workbook Model

```javascript
{
  worksheets: [
    // array of worksheet models
  ]
}
```

## Worksheet Model

```javascript
{
    // worksheet id (integer>=1)
    id: 1,

    // worksheet name
    name: "blort",

    // rows
    rows: [
        // array of row models
    ],

    // merge ranges
    "merges": [
        "A2:B3"
    ],
    "dimensions": {
        "top": 1,
        "left": 1,
        "bottom": 3,
        "right": 6
    },

    // setting for page
    pageSetup: {
        // setting for enable fit to page (default: false)
        fitToPage: false,
        paperSize: 9,
        scale: 100,
        firstPageNumber: 0,
        fitToWidth: 1,
        fitToHeight: 1,
        pageOrder: "downThenOver",
        orientation: "portrait", // (portrait | landscape)
        usePrinterDefaults: false,
        blackAndWhite: false,
        draft: false,
        cellComments: "None",
        useFirstPageNumber: false,
        horizontalDpi: 300,
        verticalDpi: 300,
        copies: 1,

        // setting for margins
        margins: {
            left: 0.7,
            right: 0.7,
            top: 0.75,
            bottom: 0.75,
            header: 0.3,
            footer: 0.3
        }
    }
}
```

## Row Model

```javascript
{
    // row number
    number: 1,
    cells: [
        // array of cell models
    ],

    // min column number
    min: 1,

    // maximum column number
    max: 6
}
```

## Cell Models

### Null Cell Model

```javascript
{
    address: "A1",
    type: 0
}
```

### Merge Cell Model

```javascript
{
    address: "B1",
    type: 1,
    master: "A1"
}
```

A merge of more than 100,000 cells does not create its cells. Only `mergeCells()` still does, to copy the style of the first cell, unless it merges whole columns. A smaller merge in a file does not create them either if it would bring the ranges of the whole workbook to more than about 1,000,000 cells: data validations, merges and defined names, in this order. The rows of a merge or a name, and all columns up to its right edge, count too. A `workbook.model` that you set has the same limit for its merges and names. The rows of the worksheet then have only the cells that are in the file or have been used; the range is in `merges`, and also in `bigMerges`.

### Number Cell Model

```javascript
{
    address: "B1",
    type: 2,
    value: 5
}
```

### String Cell Model

```javascript
{
    address: "B1",
    type: 3,
    value: "Hello, World!"
}
```

### Date Cell Model

```javascript
{
    address: "C1",
    type: 4,
    value: new Date()
}
```

### Formula Cell Model

```javascript
{
    address: "D1",
    type: 6,
    formula: "A1+A2",
    result: 7
}
```

### Hyperlink Cell Model

```javascript
{
    "address": "F1",
    "type": 5,
    "text": "www.link.com",
    "hyperlink": "http://www.link.com"
}
```
