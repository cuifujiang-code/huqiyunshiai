import { countMissingAnswers as countMissingAnswersImpl } from './handoutImportUtils'

export { parseWorkbuddyJson, pdfFileToPageImages } from './handoutImportUtils'

export function countMissingAnswers(modules: { missingAnswer?: boolean }[]): number {
  return countMissingAnswersImpl(modules as import('../types/teacher').HandoutModule[])
}
