import LegalLayout, { LegalList, LegalSection } from './LegalLayout'

export default function UploadDisclaimerPage() {
  return (
    <LegalLayout title="资源上传免责声明" updatedAt="2026年11月13日">
      <LegalSection title="一、上传前请确认">
        <LegalList
          items={[
            '你必须确保上传的试卷、讲义、辅导书、题目图片等内容已获得原权利人授权，或符合合理使用范围。',
            '严禁上传含有侵权内容、商业广告、违法信息、涉密材料或他人隐私信息的资源。',
            '严禁上传与教学无关的推广信息、账号密码、支付凭证等敏感材料。',
          ]}
        />
      </LegalSection>

      <LegalSection title="二、平台会自动做什么">
        <LegalList
          items={[
            '水印与广告清洗：系统会自动过滤常见资源站水印与浮动广告文本，减少对教学排版的干扰。',
            '公式转译：Word 中的公式会被转写为 LaTeX，便于跨设备一致显示与二次编辑。',
            '段落规整：系统会清理多余空行与分页标记，使章节结构更规整。',
            '以上处理均为自动进行，处理结果可能与原始文档存在差异，请上传后核对内容完整性。',
          ]}
        />
      </LegalSection>

      <LegalSection title="三、版权与侵权处理">
        <LegalList
          items={[
            '上传资源的著作权归原作者或你本人所有；平台仅提供存储、展示与教学使用场景的技术服务。',
            '若你收到权利人关于侵权的通知，应及时删除相关资源，并可通过反馈渠道提交申诉。',
            '对多次上传明显侵权资源的账号，平台有权限制其上传权限。',
          ]}
        />
      </LegalSection>

      <LegalSection title="四、仅供教学使用">
        <p>
          平台内全部资源仅供教师备课、组卷与教学交流使用。任何形式的商业转售、
          公开付费分发或用于其他用途，均需另行取得原权利人书面授权。
        </p>
      </LegalSection>

      <LegalSection title="五、责任提示">
        <p>
          因上传内容侵犯第三方权益或违反法律法规导致纠纷的，由上传者承担相应责任。
          我们将配合权利人及司法机关处理相关事宜。
        </p>
      </LegalSection>
    </LegalLayout>
  )
}
