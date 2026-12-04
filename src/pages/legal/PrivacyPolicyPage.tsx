import LegalLayout, { LegalList, LegalSection } from './LegalLayout'

export default function PrivacyPolicyPage() {
  return (
    <LegalLayout title="隐私政策" updatedAt="2026年11月13日">
      <LegalSection title="一、我们收集哪些信息">
        <LegalList
          items={[
            '账号信息：手机号或邮箱、角色（教师/学生）、昵称等，用于账号登录与权限判定。',
            '教学资源：你主动上传的试卷、讲义、辅导书、题目图片及其解析结果。',
            '使用记录：上传/组卷/批改等操作的类型与时间，用于配额统计、问题排查与产品改进。',
            '设备信息：浏览器类型与版本、页面访问日志，用于兼容性排查与安全防护。',
          ]}
        />
      </LegalSection>

      <LegalSection title="二、我们如何使用这些信息">
        <LegalList
          items={[
            '账号信息用于身份识别与教师/学生权限控制。',
            '教学资源用于在你授权的范围内提供资源库、组卷、批改等核心功能。',
            '使用记录用于计算剩余额度、生成学习进度与学情看板。',
            '设备信息用于排查故障与防御恶意请求，我们不会将其用于与上述目的无关的场景。',
          ]}
        />
      </LegalSection>

      <LegalSection title="三、第三方服务">
        <LegalList
          items={[
            '本平台的 AI 能力接入第三方大模型服务。发送给你的内容仅包含完成该次任务所必需的文本与图片片段。',
            '我们不会将你的账号信息、出售记录等用于广告投放或对外共享。',
            '除法律法规要求或获得你另行同意外，我们不出售你的个人信息。',
          ]}
        />
      </LegalSection>

      <LegalSection title="四、存储与保护">
        <LegalList
          items={[
            '数据存储于中华人民共和国境内。',
            '我们采用访问权限控制、传输加密等措施保护你的数据。',
            '你上传的资源默认按权限可见；标记为「仅自己可见」的不会被其他教师检索到。',
          ]}
        />
      </LegalSection>

      <LegalSection title="五、你的权利">
        <LegalList
          items={[
            '你可以查看、更正与删除自己的账号资料。',
            '你可以删除自己上传的资源；删除后将从资源库下架。',
            '你可以申请导出与删除与你账号相关的使用记录。',
            '未成年人使用本平台应取得监护人同意，监护人可代为行使上述权利。',
          ]}
        />
      </LegalSection>

      <LegalSection title="六、Cookie 与本地存储">
        <p>
          我们使用浏览器本地存储（localStorage）保存登录状态、界面偏好与草稿内容，
          用于减少重复操作。这些数据仅保存在你的设备上，清除浏览器数据即可移除。
        </p>
      </LegalSection>

      <LegalSection title="七、联系我们">
        <p>
          如需行使本政策所述权利，或对本政策有疑问，可通过站内反馈渠道与我们联系。
        </p>
      </LegalSection>
    </LegalLayout>
  )
}
