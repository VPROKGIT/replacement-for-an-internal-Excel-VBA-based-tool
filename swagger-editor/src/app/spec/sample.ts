/*
 * A small made-up API in YAML, for "Try the sample" and the tests. It uses most of what the
 * specification offers - shared parameters and responses, models with references and allOf,
 * security schemes, an extension - and comments, to show that saving keeps them.
 */
export const SAMPLE_FILE_NAME = 'library-api.yaml';

export const SAMPLE_YAML = `# Library API - a made-up example
swagger: "2.0"
info:
  title: Library API
  description: Books and loans of a small library.
  version: 1.2.0
  contact:
    name: API team
    email: api-team@example.com
host: api.example.com
basePath: /v1
schemes:
  - https
consumes:
  - application/json
produces:
  - application/json
tags:
  - name: books
    description: The catalogue
  - name: loans
securityDefinitions:
  apiKey:
    type: apiKey
    name: X-API-Key
    in: header
  oauth:
    type: oauth2
    flow: accessCode
    authorizationUrl: https://auth.example.com/authorize
    tokenUrl: https://auth.example.com/token
    scopes:
      read: Read the catalogue
      write: Change the catalogue
security:
  - apiKey: []
paths:
  /books:
    get:
      tags: [books]
      summary: List books
      operationId: listBooks
      parameters:
        - $ref: "#/parameters/limit"
        - name: author
          in: query
          description: Only books by this author
          type: string
      responses:
        200:
          description: The books
          schema:
            type: array
            items:
              $ref: "#/definitions/Book"
        default:
          $ref: "#/responses/Error"
    post:
      tags: [books]
      summary: Add a book
      operationId: addBook
      security:
        - oauth: [write]
      parameters:
        - name: book
          in: body
          required: true
          schema:
            $ref: "#/definitions/NewBook"
      responses:
        201:
          description: Added
          schema:
            $ref: "#/definitions/Book"
        default:
          $ref: "#/responses/Error"
  /books/{bookId}:
    parameters:
      - $ref: "#/parameters/bookId"
    get:
      tags: [books]
      summary: Get one book
      operationId: getBook
      responses:
        200:
          description: The book
          schema:
            $ref: "#/definitions/Book"
        404:
          $ref: "#/responses/NotFound"
    delete:
      tags: [books]
      summary: Remove a book
      operationId: deleteBook
      x-audit: true # recorded in the audit log
      responses:
        204:
          description: Removed
        404:
          $ref: "#/responses/NotFound"
  /loans:
    post:
      tags: [loans]
      summary: Lend a book
      operationId: createLoan
      consumes:
        - application/x-www-form-urlencoded
      parameters:
        - name: bookId
          in: formData
          required: true
          type: integer
          format: int64
        - name: days
          in: formData
          type: integer
          minimum: 1
          maximum: 60
          default: 21
      responses:
        201:
          description: Lent
          schema:
            $ref: "#/definitions/Loan"
parameters:
  bookId:
    name: bookId
    in: path
    required: true
    type: integer
    format: int64
  limit:
    name: limit
    in: query
    description: How many to return at most
    type: integer
    minimum: 1
    maximum: 100
    default: 20
responses:
  NotFound:
    description: No such book
    schema:
      $ref: "#/definitions/Error"
  Error:
    description: Something went wrong
    schema:
      $ref: "#/definitions/Error"
definitions:
  NewBook:
    type: object
    required: [title, authors]
    properties:
      title:
        type: string
        maxLength: 200
      authors:
        type: array
        items:
          type: string
      isbn:
        type: string
        pattern: "^[0-9-]{10,17}$"
      genre:
        type: string
        enum: [fiction, non-fiction, poetry]
  Book:
    allOf:
      - $ref: "#/definitions/NewBook"
      - type: object
        required: [id]
        properties:
          id:
            type: integer
            format: int64
            readOnly: true
          available:
            type: boolean
  Loan:
    type: object
    required: [bookId, due]
    properties:
      bookId:
        type: integer
        format: int64
      due:
        type: string
        format: date
  Error:
    type: object
    required: [code, message]
    properties:
      code:
        type: integer
        format: int32
      message:
        type: string
`;
